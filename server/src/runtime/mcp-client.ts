import { eq, sql } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
import { assistantMcpServers } from '../db/schema.js';
import { ControlPlaneApiError } from '../errors.js';
import { scrubEnv } from './env.js';
import { StdioJsonRpcClient } from './stdio-rpc.js';

export type McpClientTransport = 'stdio' | 'http';
export type McpClientState = 'connected' | 'disconnected' | 'error' | 'disabled';
export type McpClientToolTier = 1 | 2;

export const MCP_CLIENT_PRESET_IDS = ['playwright', 'filesystem', 'github', 'sqlite', 'fetch'] as const;
export type McpClientPresetId = (typeof MCP_CLIENT_PRESET_IDS)[number];

export const YEISME_MCP_PRESET_IDS = [
  'yeisme-unified-mcp',
  'eikona',
  'sonora',
  'scaena',
  'auctra',
  'anatomia',
] as const;
export type YeismeMcpPresetId = (typeof YEISME_MCP_PRESET_IDS)[number];

export const ALL_MCP_CLIENT_PRESET_IDS = [
  ...MCP_CLIENT_PRESET_IDS,
  ...YEISME_MCP_PRESET_IDS,
] as const;
export type AllMcpClientPresetId = (typeof ALL_MCP_CLIENT_PRESET_IDS)[number];

export interface McpClientPresetSpec {
  id: AllMcpClientPresetId;
  display_name: string;
  description: string;
  transport: McpClientTransport;
  default_url?: string;
  command: string;
  args: string[];
  required_env_keys: string[];
  category?: 'general' | 'yeisme';
  env_hint?: string;
}

export const MCP_CLIENT_PRESETS: Record<McpClientPresetId, McpClientPresetSpec> = {
  playwright: {
    id: 'playwright',
    display_name: 'Playwright Browser',
    description: 'Browser automation and web interaction via Playwright MCP.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
    required_env_keys: [],
    category: 'general',
  },
  filesystem: {
    id: 'filesystem',
    display_name: 'Filesystem',
    description: 'Read, list, and manage local files in allowed workspace directories.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
    required_env_keys: [],
    category: 'general',
  },
  github: {
    id: 'github',
    display_name: 'GitHub',
    description: 'Repositories, issues, pull requests, and code search via GitHub MCP.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    required_env_keys: ['GITHUB_PERSONAL_ACCESS_TOKEN'],
    category: 'general',
    env_hint: 'GITHUB_PERSONAL_ACCESS_TOKEN',
  },
  sqlite: {
    id: 'sqlite',
    display_name: 'SQLite',
    description: 'Query and inspect local SQLite databases.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-sqlite', '--db-path', './data.db'],
    required_env_keys: [],
    category: 'general',
  },
  fetch: {
    id: 'fetch',
    display_name: 'Web Fetch',
    description: 'Fetch web pages and extract Markdown content.',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-fetch'],
    required_env_keys: [],
    category: 'general',
  },
};

export const YEISME_MCP_PRESETS: Record<YeismeMcpPresetId, McpClientPresetSpec> = {
  'yeisme-unified-mcp': {
    id: 'yeisme-unified-mcp',
    display_name: 'Yeisme Unified MCP (Eikona/Scaena/Sonora)',
    description: 'Unified Yeisme toolchain gateway covering Eikona, Scaena, and Sonora.',
    transport: 'http',
    default_url: 'http://10.10.1.101:18975/mcp',
    command: 'mcp-gateway',
    args: [],
    required_env_keys: ['YEISME_MCP_TOKEN'],
    category: 'yeisme',
    env_hint: 'YEISME_MCP_TOKEN',
  },
  eikona: {
    id: 'eikona',
    display_name: 'Eikona 视觉生图',
    description: 'Yeisme Eikona image generation and artifact review MCP.',
    transport: 'http',
    default_url: 'http://10.10.1.101:18977/mcp',
    command: 'eikona',
    args: ['mcp', '--transport', 'stdio'],
    required_env_keys: ['YEISME_MCP_TOKEN'],
    category: 'yeisme',
    env_hint: 'YEISME_MCP_TOKEN',
  },
  sonora: {
    id: 'sonora',
    display_name: 'Sonora 语音配音',
    description: 'Yeisme Sonora TTS voiceover and sound effects MCP.',
    transport: 'http',
    default_url: 'http://10.10.1.101:18980/mcp',
    command: 'sonora',
    args: ['mcp', 'serve', '--stdio'],
    required_env_keys: ['YEISME_MCP_TOKEN'],
    category: 'yeisme',
    env_hint: 'YEISME_MCP_TOKEN',
  },
  scaena: {
    id: 'scaena',
    display_name: 'Scaena 分镜视频',
    description: 'Yeisme Scaena storyboard and video production MCP.',
    transport: 'http',
    default_url: 'http://10.10.1.101:18979/mcp',
    command: 'scaena',
    args: ['mcp', 'serve', '--stdio'],
    required_env_keys: ['YEISME_MCP_TOKEN'],
    category: 'yeisme',
    env_hint: 'YEISME_MCP_TOKEN',
  },
  auctra: {
    id: 'auctra',
    display_name: 'Auctra 剧本创作',
    description: 'Yeisme Auctra script authoring and draft capabilities MCP.',
    transport: 'http',
    default_url: 'http://10.10.1.101:18983/mcp',
    command: 'auctra',
    args: ['mcp', 'serve', '--stdio'],
    required_env_keys: ['YEISME_MCP_TOKEN'],
    category: 'yeisme',
    env_hint: 'YEISME_MCP_TOKEN',
  },
  anatomia: {
    id: 'anatomia',
    display_name: 'Anatomia 拆解分析',
    description: 'Yeisme Anatomia media decomposition and analysis MCP.',
    transport: 'http',
    default_url: 'http://10.10.1.101:27879/mcp',
    command: 'anatomia',
    args: ['mcp', 'serve', '--stdio'],
    required_env_keys: ['YEISME_MCP_TOKEN'],
    category: 'yeisme',
    env_hint: 'YEISME_MCP_TOKEN',
  },
};

export const ALL_MCP_CLIENT_PRESETS: Record<AllMcpClientPresetId, McpClientPresetSpec> = {
  ...MCP_CLIENT_PRESETS,
  ...YEISME_MCP_PRESETS,
};

export interface McpClientToolSpec {
  name: string;
  namespaced_name: string;
  description: string;
  input_schema: Record<string, unknown>;
  tier: McpClientToolTier;
  require_approval: boolean;
}

export interface StoredMcpClientServer {
  owner_ref: string;
  server_ref: string;
  display_name: string;
  transport: McpClientTransport;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  enabled: boolean;
  require_approval: boolean;
  preset_id?: string;
  state: McpClientState;
  last_error?: string;
  last_probed_at?: string;
  tools: McpClientToolSpec[];
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface McpClientServerView {
  schema: 'lares.mcp_client_server.v1';
  server_ref: string;
  display_name: string;
  transport: McpClientTransport;
  command?: string;
  args?: string[];
  cwd?: string;
  has_env_keys: boolean;
  env_keys: string[];
  url?: string;
  has_header_keys: boolean;
  header_keys: string[];
  enabled: boolean;
  require_approval: boolean;
  preset_id?: string;
  state: McpClientState;
  last_error?: string;
  last_probed_at?: string;
  tools: McpClientToolSpec[];
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface McpClientProbeResult extends McpClientServerView {
  ok: boolean;
  error?: string;
}

export interface McpClientCallToolResult {
  ok: boolean;
  isError: boolean;
  text: string;
  content: unknown[];
  structuredContent?: unknown;
  error?: string;
}

export interface McpClientUpsertInput {
  server_ref?: unknown;
  preset_id?: unknown;
  display_name?: unknown;
  transport?: unknown;
  command?: unknown;
  args?: unknown;
  cwd?: unknown;
  env?: unknown;
  url?: unknown;
  headers?: unknown;
  enabled?: unknown;
  require_approval?: unknown;
}

const DATA_SCHEMA = 'lares.mcp_client.v1';
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 120_000;
const MCP_PROTOCOL_VERSION = '2024-11-05';
const TIER2_KEYWORD_RE =
  /(?:^|[^a-z])(write|writes|writing|delete|deletes|deleting|exec|execute|executes|executing|send|sends|sending|post|posts|posting|push|pushes|pushing|click|clicks|clicking|type|types|typing)(?:$|[^a-z])/i;

function isMcpPresetId(value: string): value is AllMcpClientPresetId {
  return (ALL_MCP_CLIENT_PRESET_IDS as readonly string[]).includes(value);
}

function normalizeServerRef(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'server_ref must be a string.');
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'server_ref must be 1..64 characters.');
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(trimmed) || trimmed.includes('__')) {
    throw new ControlPlaneApiError(
      400,
      'invalid_argument',
      'server_ref must match /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/ and must not contain "__".',
    );
  }
  return trimmed;
}

function sanitizeImportedServerRef(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/_{2,}/g, '_')
    .replace(/^[^a-zA-Z0-9]+|-+$/g, '')
    .slice(0, 64);
  return cleaned;
}

function validateHttpUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'url is required for http MCP transport.');
  }
  const trimmed = raw.trim();
  if (trimmed.length > 500) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'url is too long.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'url must be a valid HTTP/HTTPS URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'url must use http or https protocol.');
  }
  if (parsed.username || parsed.password) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Do not embed credentials in url; use headers or env.');
  }
  return parsed.toString();
}

function normalizeStringRecord(raw: unknown, fieldName: string): Record<string, string> {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ControlPlaneApiError(400, 'invalid_argument', `${fieldName} must be an object of string key/value pairs.`);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    if (!key) continue;
    if (typeof v !== 'string') {
      throw new ControlPlaneApiError(400, 'invalid_argument', `${fieldName}.${key} must be a string.`);
    }
    out[key] = v;
  }
  return out;
}

function normalizeArgs(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'args must be an array of strings.');
  }
  return raw.map((item, idx) => {
    if (typeof item !== 'string') {
      throw new ControlPlaneApiError(400, 'invalid_argument', `args[${idx}] must be a string.`);
    }
    return item;
  });
}

function normalizeForTierCheck(text: string): string {
  return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_./-]+/g, ' ');
}

export function inferMcpToolTier(
  name: string,
  description = '',
  requireApproval = false,
): McpClientToolTier {
  if (requireApproval) return 2;
  const normalized = normalizeForTierCheck(`${name} ${description}`);
  return TIER2_KEYWORD_RE.test(normalized) ? 2 : 1;
}

export function buildMcpToolNamespacedName(serverRef: string, toolName: string): string {
  return `mcp__${serverRef}__${toolName}`;
}

function dbRowKey(owner: string, serverRef: string): string {
  return `mcpc:${encodeURIComponent(owner)}:${encodeURIComponent(serverRef)}`;
}

function redactSecretStrings(text: string, server?: StoredMcpClientServer): string {
  let out = text;
  if (server?.env) {
    for (const val of Object.values(server.env)) {
      if (val && val.length >= 4) {
        out = out.split(val).join('[REDACTED]');
      }
    }
  }
  if (server?.headers) {
    for (const val of Object.values(server.headers)) {
      if (val && val.length >= 4) {
        out = out.split(val).join('[REDACTED]');
      }
    }
  }
  return out.slice(0, 400);
}

function clampTimeout(timeoutMs?: number): number {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs)) return DEFAULT_TIMEOUT_MS;
  return Math.max(100, Math.min(MAX_TIMEOUT_MS, Math.floor(timeoutMs)));
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { type: 'object', properties: {} };
  }
  return raw as Record<string, unknown>;
}

function extractMcpToolCallText(content: unknown[], structuredContent?: unknown): string {
  const parts: string[] = [];
  for (const item of content) {
    if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      if (rec.type === 'text' && typeof rec.text === 'string') {
        parts.push(rec.text);
      } else {
        parts.push(JSON.stringify(rec));
      }
    } else if (item !== undefined) {
      parts.push(String(item));
    }
  }
  if (parts.length > 0) return parts.join('\n');
  if (structuredContent !== undefined) return JSON.stringify(structuredContent);
  return '';
}

export class McpClientManager {
  private servers = new Map<string, StoredMcpClientServer>();
  private db?: AssistantDb;
  private pending: Array<{ promise: Promise<unknown>; onError?: () => void }> = [];
  public fetchImpl?: typeof fetch;

  constructor(opts: { fetchImpl?: typeof fetch } = {}) {
    if (opts.fetchImpl) this.fetchImpl = opts.fetchImpl;
  }

  private mapKey(owner: string, serverRef: string): string {
    return `${owner}|${serverRef}`;
  }

  private enqueue(op: Promise<unknown>, onError?: () => void): void {
    const promise = Promise.resolve(op);
    promise.catch(() => undefined);
    this.pending.push({ promise, onError });
  }

  async attach(db: AssistantDb): Promise<void> {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS assistant_mcp_servers (
        server_ref text PRIMARY KEY,
        owner_ref text NOT NULL,
        state text NOT NULL DEFAULT 'disconnected',
        revision integer NOT NULL DEFAULT 1,
        data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await db.execute(
      sql`CREATE INDEX IF NOT EXISTS assistant_mcp_servers_owner_idx ON assistant_mcp_servers (owner_ref, updated_at)`,
    );
    this.db = db;

    const rows = await db.select().from(assistantMcpServers);
    for (const r of rows) {
      const parsed = (typeof r.dataJson === 'string' ? JSON.parse(r.dataJson) : r.dataJson) as Record<string, unknown> | null;
      if (!parsed || parsed.schema !== DATA_SCHEMA || !parsed.mcp_client || typeof parsed.mcp_client !== 'object') {
        continue;
      }
      const rec = parsed.mcp_client as StoredMcpClientServer;
      const owner = typeof rec.owner_ref === 'string' && rec.owner_ref ? rec.owner_ref : r.ownerRef;
      if (!owner || typeof rec.server_ref !== 'string' || !rec.server_ref) continue;
      this.servers.set(this.mapKey(owner, rec.server_ref), {
        ...rec,
        owner_ref: owner,
        tools: Array.isArray(rec.tools) ? rec.tools.map((t) => ({ ...t })) : [],
        ...(rec.args ? { args: [...rec.args] } : {}),
        ...(rec.env ? { env: { ...rec.env } } : {}),
        ...(rec.headers ? { headers: { ...rec.headers } } : {}),
      });
    }
  }

  async settle(): Promise<void> {
    const ops = this.pending;
    this.pending = [];
    if (ops.length === 0) return;
    const results = await Promise.allSettled(ops.map((entry) => entry.promise));
    let firstError: unknown;
    let hasError = false;
    for (let i = results.length - 1; i >= 0; i--) {
      const res = results[i]!;
      if (res.status === 'rejected') {
        ops[i]!.onError?.();
        firstError = res.reason;
        hasError = true;
      }
    }
    if (hasError) throw firstError;
  }

  reset(): void {
    this.servers.clear();
    this.db = undefined;
    this.pending = [];
  }

  private persistRecord(record: StoredMcpClientServer): void {
    if (!this.db) return;
    const pk = dbRowKey(record.owner_ref, record.server_ref);
    const updatedAt = new Date(record.updated_at);
    const hasSecrets =
      Boolean(record.env && Object.keys(record.env).length > 0) ||
      Boolean(record.headers && Object.keys(record.headers).length > 0);
    const dataJson = {
      schema: DATA_SCHEMA,
      mcp_client: record,
      // Compatibility projection so OfficePersistenceBridge.hydrateFromStorage can coexist
      // on assistant_mcp_servers without reading secrets or failing on missing server.tools.
      server: {
        server_ref: pk,
        display_name: record.display_name,
        transport: record.transport,
        state: record.enabled ? record.state : 'disabled',
        auth: hasSecrets ? 'set' : 'none',
        tools: [],
        used_by: [],
        revision: record.revision,
      },
    };
    this.enqueue(
      this.db
        .insert(assistantMcpServers)
        .values({
          serverRef: pk,
          ownerRef: record.owner_ref,
          state: record.enabled ? record.state : 'disabled',
          revision: record.revision,
          dataJson,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: [assistantMcpServers.serverRef],
          set: {
            state: record.enabled ? record.state : 'disabled',
            revision: record.revision,
            dataJson,
            updatedAt,
          },
        }),
    );
  }

  private persistDelete(owner: string, serverRef: string): void {
    if (!this.db) return;
    const pk = dbRowKey(owner, serverRef);
    this.enqueue(this.db.delete(assistantMcpServers).where(eq(assistantMcpServers.serverRef, pk)));
  }

  toView(record: StoredMcpClientServer): McpClientServerView {
    const envKeys = record.env ? Object.keys(record.env).sort() : [];
    const headerKeys = record.headers ? Object.keys(record.headers).sort() : [];
    return {
      schema: 'lares.mcp_client_server.v1',
      server_ref: record.server_ref,
      display_name: record.display_name,
      transport: record.transport,
      ...(record.command !== undefined ? { command: record.command } : {}),
      ...(record.args !== undefined ? { args: [...record.args] } : {}),
      ...(record.cwd !== undefined ? { cwd: record.cwd } : {}),
      has_env_keys: envKeys.length > 0,
      env_keys: envKeys,
      ...(record.url !== undefined ? { url: record.url } : {}),
      has_header_keys: headerKeys.length > 0,
      header_keys: headerKeys,
      enabled: record.enabled,
      require_approval: record.require_approval,
      ...(record.preset_id ? { preset_id: record.preset_id } : {}),
      state: record.enabled ? record.state : 'disabled',
      ...(record.last_error ? { last_error: record.last_error } : {}),
      ...(record.last_probed_at ? { last_probed_at: record.last_probed_at } : {}),
      tools: record.tools.map((t) => ({ ...t })),
      revision: record.revision,
      created_at: record.created_at,
      updated_at: record.updated_at,
    };
  }

  getRawServer(owner: string, serverRef: string): StoredMcpClientServer | undefined {
    return this.servers.get(this.mapKey(owner, serverRef));
  }

  private requireServer(owner: string, serverRef: string): StoredMcpClientServer {
    const rec = this.servers.get(this.mapKey(owner, serverRef));
    if (!rec) {
      throw new ControlPlaneApiError(404, 'not_found', `MCP server not found: ${serverRef}`);
    }
    return rec;
  }

  listServers(owner: string): McpClientServerView[] {
    const out: StoredMcpClientServer[] = [];
    for (const rec of this.servers.values()) {
      if (rec.owner_ref === owner) out.push(rec);
    }
    out.sort((a, b) => a.server_ref.localeCompare(b.server_ref));
    return out.map((r) => this.toView(r));
  }

  getServer(owner: string, serverRef: string): McpClientServerView {
    return this.toView(this.requireServer(owner, serverRef));
  }

  listEnabledTools(owner: string): Array<{ server: StoredMcpClientServer; tool: McpClientToolSpec }> {
    const out: Array<{ server: StoredMcpClientServer; tool: McpClientToolSpec }> = [];
    for (const rec of this.servers.values()) {
      if (rec.owner_ref !== owner || !rec.enabled) continue;
      for (const tool of rec.tools) {
        out.push({ server: rec, tool });
      }
    }
    return out;
  }

  listPresets(category?: 'general' | 'yeisme'): McpClientPresetSpec[] {
    const all = Object.values(ALL_MCP_CLIENT_PRESETS);
    return category ? all.filter((p) => (p.category ?? 'general') === category) : all;
  }

  createPresetServer(
    owner: string,
    presetId: string,
    overrides: {
      server_ref?: string;
      display_name?: string;
      transport?: McpClientTransport;
      url?: string;
      headers?: Record<string, string>;
      command?: string;
      args?: string[];
      cwd?: string;
      env?: Record<string, string>;
      enabled?: boolean;
      require_approval?: boolean;
    } = {},
  ): McpClientServerView {
    if (!isMcpPresetId(presetId)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown MCP preset: ${presetId}`);
    }
    const preset = ALL_MCP_CLIENT_PRESETS[presetId];
    const transport = overrides.transport ?? preset.transport;
    return this.upsertServer(owner, {
      server_ref: overrides.server_ref ?? preset.id,
      preset_id: preset.id,
      display_name: overrides.display_name ?? preset.display_name,
      transport,
      ...(transport === 'http'
        ? {
            url: overrides.url ?? preset.default_url,
            ...(overrides.headers !== undefined ? { headers: overrides.headers } : {}),
          }
        : {
            command: overrides.command ?? preset.command,
            args: overrides.args ?? preset.args,
            ...(overrides.cwd !== undefined ? { cwd: overrides.cwd } : {}),
            ...(overrides.env !== undefined ? { env: overrides.env } : {}),
          }),
      ...(overrides.enabled !== undefined ? { enabled: overrides.enabled } : {}),
      ...(overrides.require_approval !== undefined ? { require_approval: overrides.require_approval } : {}),
    });
  }

  upsertServer(owner: string, input: McpClientUpsertInput): McpClientServerView {
    const rawPreset = typeof input.preset_id === 'string' && input.preset_id.trim() ? input.preset_id.trim() : undefined;
    if (rawPreset && !isMcpPresetId(rawPreset)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown MCP preset: ${rawPreset}`);
    }
    const presetId: AllMcpClientPresetId | undefined = rawPreset && isMcpPresetId(rawPreset) ? rawPreset : undefined;
    const rawRef = input.server_ref ?? presetId;
    const serverRef = normalizeServerRef(rawRef);
    const existing = this.servers.get(this.mapKey(owner, serverRef));
    const preset = presetId
      ? ALL_MCP_CLIENT_PRESETS[presetId]
      : !existing && isMcpPresetId(serverRef)
        ? ALL_MCP_CLIENT_PRESETS[serverRef]
        : undefined;

    let transport: McpClientTransport;
    if (input.transport !== undefined) {
      if (input.transport !== 'stdio' && input.transport !== 'http') {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'transport must be "stdio" or "http".');
      }
      transport = input.transport;
    } else if (typeof input.url === 'string' && input.url.trim()) {
      transport = 'http';
    } else if (typeof input.command === 'string' && input.command.trim()) {
      transport = 'stdio';
    } else if (existing) {
      transport = existing.transport;
    } else if (preset) {
      transport = preset.transport;
    } else {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'transport (or command/url) is required.');
    }

    const displayName =
      typeof input.display_name === 'string' && input.display_name.trim()
        ? input.display_name.trim().slice(0, 120)
        : existing?.display_name ?? preset?.display_name ?? serverRef;

    const enabled =
      input.enabled !== undefined
        ? Boolean(input.enabled)
        : existing?.enabled ?? true;
    const requireApproval =
      input.require_approval !== undefined
        ? Boolean(input.require_approval)
        : existing?.require_approval ?? false;

    const nowIso = new Date().toISOString();
    let next: StoredMcpClientServer;

    if (transport === 'stdio') {
      const commandRaw =
        input.command !== undefined
          ? input.command
          : existing?.transport === 'stdio'
            ? existing.command
            : preset?.command;
      if (typeof commandRaw !== 'string' || !commandRaw.trim()) {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'command is required for stdio MCP transport.');
      }
      const command = commandRaw.trim();
      const args =
        input.args !== undefined
          ? normalizeArgs(input.args)
          : existing?.transport === 'stdio' && existing.args
            ? [...existing.args]
            : preset
              ? [...preset.args]
              : [];
      const cwd =
        input.cwd !== undefined
          ? typeof input.cwd === 'string' && input.cwd.trim()
            ? input.cwd.trim()
            : undefined
          : existing?.cwd;
      const env =
        'env' in input
          ? normalizeStringRecord(input.env, 'env')
          : existing?.env
            ? { ...existing.env }
            : undefined;

      next = {
        owner_ref: owner,
        server_ref: serverRef,
        display_name: displayName,
        transport: 'stdio',
        command,
        args,
        ...(cwd !== undefined ? { cwd } : {}),
        ...(env !== undefined ? { env } : {}),
        enabled,
        require_approval: requireApproval,
        ...(rawPreset || existing?.preset_id || preset?.id
          ? { preset_id: rawPreset ?? existing?.preset_id ?? preset?.id }
          : {}),
        state: enabled ? existing?.state ?? 'disconnected' : 'disabled',
        ...(existing?.last_error ? { last_error: existing.last_error } : {}),
        ...(existing?.last_probed_at ? { last_probed_at: existing.last_probed_at } : {}),
        tools: (existing?.tools ?? []).map((t) => ({
          ...t,
          require_approval: requireApproval || t.require_approval,
          tier: inferMcpToolTier(t.name, t.description, requireApproval),
        })),
        revision: (existing?.revision ?? 0) + 1,
        created_at: existing?.created_at ?? nowIso,
        updated_at: nowIso,
      };
    } else {
      const urlRaw =
        input.url !== undefined
          ? input.url
          : existing?.transport === 'http'
            ? existing.url
            : preset?.default_url;
      const url = validateHttpUrl(urlRaw);
      const headers =
        'headers' in input
          ? normalizeStringRecord(input.headers, 'headers')
          : existing?.headers
            ? { ...existing.headers }
            : undefined;

      next = {
        owner_ref: owner,
        server_ref: serverRef,
        display_name: displayName,
        transport: 'http',
        url,
        ...(headers !== undefined ? { headers } : {}),
        enabled,
        require_approval: requireApproval,
        ...(rawPreset || existing?.preset_id || preset?.id
          ? { preset_id: rawPreset ?? existing?.preset_id ?? preset?.id }
          : {}),
        state: enabled ? existing?.state ?? 'disconnected' : 'disabled',
        ...(existing?.last_error ? { last_error: existing.last_error } : {}),
        ...(existing?.last_probed_at ? { last_probed_at: existing.last_probed_at } : {}),
        tools: (existing?.tools ?? []).map((t) => ({
          ...t,
          require_approval: requireApproval || t.require_approval,
          tier: inferMcpToolTier(t.name, t.description, requireApproval),
        })),
        revision: (existing?.revision ?? 0) + 1,
        created_at: existing?.created_at ?? nowIso,
        updated_at: nowIso,
      };
    }

    this.servers.set(this.mapKey(owner, serverRef), next);
    this.persistRecord(next);
    return this.toView(next);
  }

  deleteServer(owner: string, serverRef: string): { deleted: true; server_ref: string } {
    this.requireServer(owner, serverRef);
    this.servers.delete(this.mapKey(owner, serverRef));
    this.persistDelete(owner, serverRef);
    return { deleted: true, server_ref: serverRef };
  }

  importMcpJson(
    owner: string,
    rawJson: unknown,
  ): { imported: McpClientServerView[]; count: number; skipped: Array<{ name: string; reason: string }> } {
    let parsed: unknown = rawJson;
    if (typeof parsed === 'string') {
      try {
        parsed = JSON.parse(parsed);
      } catch {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid mcp.json payload: malformed JSON.');
      }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'mcp.json must be a JSON object with mcpServers.');
    }
    const obj = parsed as Record<string, unknown>;
    const serversNode = obj.mcpServers ?? obj.mcp_servers;
    if (!serversNode || typeof serversNode !== 'object' || Array.isArray(serversNode)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'mcp.json must contain an "mcpServers" object.');
    }

    const imported: McpClientServerView[] = [];
    const skipped: Array<{ name: string; reason: string }> = [];

    for (const [rawName, entryRaw] of Object.entries(serversNode as Record<string, unknown>)) {
      const serverRef = sanitizeImportedServerRef(rawName);
      if (!serverRef) {
        skipped.push({ name: rawName, reason: 'Invalid server name.' });
        continue;
      }
      if (!entryRaw || typeof entryRaw !== 'object' || Array.isArray(entryRaw)) {
        skipped.push({ name: rawName, reason: 'Server entry must be an object.' });
        continue;
      }
      const entry = entryRaw as Record<string, unknown>;
      const hasUrl = typeof entry.url === 'string' && entry.url.trim().length > 0;
      const hasCommand = typeof entry.command === 'string' && entry.command.trim().length > 0;
      if (!hasUrl && !hasCommand) {
        skipped.push({ name: rawName, reason: 'Entry must specify either command (stdio) or url (http).' });
        continue;
      }

      const enabled = entry.disabled === true ? false : entry.enabled !== false;
      const view = this.upsertServer(owner, {
        server_ref: serverRef,
        display_name: typeof entry.display_name === 'string' && entry.display_name.trim() ? entry.display_name : rawName,
        transport: hasUrl ? 'http' : 'stdio',
        ...(hasCommand ? { command: entry.command, args: entry.args ?? [], cwd: entry.cwd } : {}),
        ...(entry.env !== undefined ? { env: entry.env } : {}),
        ...(hasUrl ? { url: entry.url } : {}),
        ...(entry.headers !== undefined ? { headers: entry.headers } : {}),
        enabled,
        ...(entry.require_approval !== undefined ? { require_approval: entry.require_approval } : {}),
      });
      imported.push(view);
    }

    return { imported, count: imported.length, skipped };
  }

  private async httpRpc(
    server: StoredMcpClientServer,
    method: string,
    params: unknown,
    timeoutMs: number,
    opts: { sessionId?: string; id?: number | null } = {},
  ): Promise<{ result: unknown; sessionId?: string }> {
    const fetchFn = this.fetchImpl ?? fetch;
    const isNotification = opts.id === null;
    const payload = isNotification
      ? { jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) }
      : { jsonrpc: '2.0', id: opts.id ?? 1, method, ...(params !== undefined ? { params } : {}) };
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(server.headers ?? {}),
      ...(opts.sessionId ? { 'mcp-session-id': opts.sessionId } : {}),
    };
    const res = await fetchFn(server.url!, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const nextSessionId = res.headers.get('mcp-session-id') ?? opts.sessionId;
    if (isNotification) {
      return { result: undefined, sessionId: nextSessionId };
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      const err = new Error(`HTTP ${res.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`) as Error & {
        httpStatus?: number;
      };
      err.httpStatus = res.status;
      throw err;
    }
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    let rpcBody: { result?: unknown; error?: { code?: number; message?: string } } | null = null;
    if (contentType.includes('text/event-stream')) {
      const sseText = await res.text();
      for (const line of sseText.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          const parsed = JSON.parse(data) as { id?: unknown; result?: unknown; error?: { code?: number; message?: string } };
          if (parsed && (parsed.result !== undefined || parsed.error !== undefined)) {
            rpcBody = parsed;
          }
        } catch {
          // ignore non-json SSE data frames
        }
      }
    } else {
      rpcBody = (await res.json().catch(() => null)) as {
        result?: unknown;
        error?: { code?: number; message?: string };
      } | null;
    }
    if (!rpcBody || typeof rpcBody !== 'object') {
      throw new Error('Malformed JSON-RPC 2.0 response from HTTP MCP server.');
    }
    if (rpcBody.error) {
      const err = new Error(rpcBody.error.message ?? `MCP JSON-RPC error (${rpcBody.error.code ?? -1})`) as Error & {
        rpcCode?: number;
      };
      err.rpcCode = rpcBody.error.code;
      throw err;
    }
    return { result: rpcBody.result, sessionId: nextSessionId };
  }

  private async withStdioSession<T>(
    server: StoredMcpClientServer,
    timeoutMs: number,
    fn: (client: StdioJsonRpcClient, deadline: number) => Promise<T>,
  ): Promise<T> {
    if (!server.command) {
      throw new Error('stdio command is not configured.');
    }
    const deadline = Date.now() + timeoutMs;
    const remaining = () => Math.max(100, deadline - Date.now());
    const client = new StdioJsonRpcClient({
      jsonrpc2: true,
      exitErrorMessage: (code) => `MCP stdio process exited (${code})`,
    });
    const childEnv = {
      ...scrubEnv(process.env),
      ...(server.env ?? {}),
    };
    try {
      client.spawn([server.command, ...(server.args ?? [])], {
        env: childEnv,
        ...(server.cwd ? { cwd: server.cwd } : {}),
      });
      await client.request(
        'initialize',
        {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'lares', version: '0.1.0' },
        },
        remaining(),
      );
      client.notify('notifications/initialized', {});
      return await fn(client, deadline);
    } finally {
      await client.terminate(250);
      client.dispose();
    }
  }

  async probeAndListTools(owner: string, serverRef: string, timeoutMs?: number): Promise<McpClientProbeResult> {
    const server = this.requireServer(owner, serverRef);
    if (!server.enabled) {
      throw new ControlPlaneApiError(
        409,
        'invalid_state',
        'Disabled MCP server cannot be probed; enable it first.',
        false,
        'enable_first',
      );
    }
    const effectiveTimeout = clampTimeout(timeoutMs);
    const nowIso = new Date().toISOString();

    try {
      const rawTools: Array<Record<string, unknown>> = [];
      if (server.transport === 'stdio') {
        await this.withStdioSession(server, effectiveTimeout, async (client, deadline) => {
          let cursor: string | undefined;
          for (let page = 0; page < 10; page++) {
            const res = (await client.request(
              'tools/list',
              cursor ? { cursor } : {},
              Math.max(100, deadline - Date.now()),
            )) as { tools?: unknown[]; nextCursor?: string } | undefined;
            if (Array.isArray(res?.tools)) {
              for (const item of res.tools) {
                if (item && typeof item === 'object') rawTools.push(item as Record<string, unknown>);
              }
            }
            if (typeof res?.nextCursor === 'string' && res.nextCursor) cursor = res.nextCursor;
            else break;
          }
        });
      } else {
        const deadline = Date.now() + effectiveTimeout;
        const init = await this.httpRpc(
          server,
          'initialize',
          {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: 'lares', version: '0.1.0' },
          },
          Math.max(100, deadline - Date.now()),
          { id: 1 },
        );
        await this.httpRpc(server, 'notifications/initialized', {}, Math.max(100, deadline - Date.now()), {
          sessionId: init.sessionId,
          id: null,
        }).catch(() => undefined);

        let cursor: string | undefined;
        let sessionId = init.sessionId;
        for (let page = 0; page < 10; page++) {
          const listed = await this.httpRpc(
            server,
            'tools/list',
            cursor ? { cursor } : {},
            Math.max(100, deadline - Date.now()),
            { sessionId, id: 2 + page },
          );
          sessionId = listed.sessionId ?? sessionId;
          const res = listed.result as { tools?: unknown[]; nextCursor?: string } | undefined;
          if (Array.isArray(res?.tools)) {
            for (const item of res.tools) {
              if (item && typeof item === 'object') rawTools.push(item as Record<string, unknown>);
            }
          }
          if (typeof res?.nextCursor === 'string' && res.nextCursor) cursor = res.nextCursor;
          else break;
        }
      }

      const mappedTools: McpClientToolSpec[] = [];
      for (const raw of rawTools) {
        const toolName = typeof raw.name === 'string' ? raw.name.trim() : '';
        if (!toolName) continue;
        const description = typeof raw.description === 'string' ? raw.description : '';
        const explicitApproval = raw.require_approval === true;
        const requireApproval = server.require_approval || explicitApproval;
        mappedTools.push({
          name: toolName,
          namespaced_name: buildMcpToolNamespacedName(server.server_ref, toolName),
          description,
          input_schema: parseJsonObject(raw.inputSchema ?? raw.input_schema),
          tier: inferMcpToolTier(toolName, description, requireApproval),
          require_approval: requireApproval,
        });
      }

      const updated: StoredMcpClientServer = {
        ...server,
        state: 'connected',
        last_error: undefined,
        last_probed_at: nowIso,
        tools: mappedTools,
        revision: server.revision + 1,
        updated_at: nowIso,
      };
      this.servers.set(this.mapKey(owner, serverRef), updated);
      this.persistRecord(updated);
      return { ok: true, ...this.toView(updated) };
    } catch (err) {
      const safeErr = redactSecretStrings(err instanceof Error ? err.message : String(err), server);
      const updated: StoredMcpClientServer = {
        ...server,
        state: 'error',
        last_error: safeErr,
        last_probed_at: nowIso,
        revision: server.revision + 1,
        updated_at: nowIso,
      };
      this.servers.set(this.mapKey(owner, serverRef), updated);
      this.persistRecord(updated);
      return { ok: false, error: safeErr, ...this.toView(updated) };
    }
  }

  async callTool(
    owner: string,
    serverRef: string,
    toolName: string,
    args: Record<string, unknown> = {},
    timeoutMs?: number,
    options: { initializeFirst?: boolean } = {},
  ): Promise<McpClientCallToolResult> {
    const server = this.requireServer(owner, serverRef);
    if (!server.enabled) {
      throw new ControlPlaneApiError(409, 'invalid_state', `MCP server ${serverRef} is disabled.`);
    }
    const effectiveTimeout = clampTimeout(timeoutMs);

    try {
      let rawResult: unknown;
      if (server.transport === 'stdio') {
        rawResult = await this.withStdioSession(server, effectiveTimeout, async (client, deadline) => {
          return await client.request(
            'tools/call',
            { name: toolName, arguments: args },
            Math.max(100, deadline - Date.now()),
          );
        });
      } else {
        const deadline = Date.now() + effectiveTimeout;
        const initializedCall = async () => {
          const init = await this.httpRpc(
            server,
            'initialize',
            {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: {},
              clientInfo: { name: 'lares', version: '0.1.0' },
            },
            Math.max(100, deadline - Date.now()),
            { id: 1 },
          );
          await this.httpRpc(server, 'notifications/initialized', {}, Math.max(100, deadline - Date.now()), {
            sessionId: init.sessionId,
            id: null,
          }).catch(() => undefined);
          const called = await this.httpRpc(
            server,
            'tools/call',
            { name: toolName, arguments: args },
            Math.max(100, deadline - Date.now()),
            { sessionId: init.sessionId, id: 2 },
          );
          return called.result;
        };
        if (options.initializeFirst) {
          // Stateful edits must never be submitted twice after an ambiguous RPC error.
          rawResult = await initializedCall();
        } else {
          try {
            rawResult = (await this.httpRpc(server, 'tools/call', { name: toolName, arguments: args },
              Math.max(100, deadline - Date.now()), { id: 1 })).result;
          } catch (err) {
            const httpErr = err as { httpStatus?: number; rpcCode?: number };
            if (httpErr.httpStatus !== 400 && httpErr.httpStatus !== 404 && httpErr.rpcCode !== -32000) throw err;
            rawResult = await initializedCall();
          }
        }
      }

      const resObj = (rawResult && typeof rawResult === 'object' ? rawResult : {}) as {
        content?: unknown[];
        isError?: boolean;
        structuredContent?: unknown;
      };
      const content = Array.isArray(resObj.content) ? resObj.content : [];
      const isError = resObj.isError === true;
      const text = extractMcpToolCallText(content, resObj.structuredContent);
      return {
        ok: !isError,
        isError,
        text,
        content,
        ...(resObj.structuredContent !== undefined ? { structuredContent: resObj.structuredContent } : {}),
        ...(isError ? { error: text || 'MCP tool returned isError=true' } : {}),
      };
    } catch (err) {
      const safeErr = redactSecretStrings(err instanceof Error ? err.message : String(err), server);
      return {
        ok: false,
        isError: true,
        text: '',
        content: [],
        error: safeErr,
      };
    }
  }
}
