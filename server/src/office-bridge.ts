import { extensionDisabledResponse, resolveExtensionFlagsFromEnv } from './extensions/capability-gate.js';
import { OfficeMemoryFacade, OfficePromptFacade } from './memory/office-memory.js';
import { officeAssetService } from './assets-hub/asset-and-memory-service.js';
import { assistantMemories, assistantPromptApps } from './db/schema.js';
import { ControlPlaneApiError } from './errors.js';
import { HERDR_ALLOWED_KEYS } from './runtime/herdr-workspace.js';
import { createOfficeConnectorHost, type OfficeConnectorHost } from './connectors-office/index.js';
import {
  handleOfficeToolingAndConnectorRoutes,
  MemoryVaultService,
  PromptAppService,
  ToolingAndKnowledgeHub,
  ToolingAuditLog,
  type McpServerItem,
} from './tooling/index.js';
import { EcosystemDelegatorHub } from './ecosystem/index.js';
import { executePluginCliCommand, PluginHost } from './plugins/index.js';
import { handlePluginAndRealtimeRoutes, RealtimeService } from './realtime/index.js';
import { PairingService } from './realtime/pairing.js';
import { OfficePersistenceBridge } from './office-persistence.js';
import { runtimeKindFromRef } from './agents-audit.js';
import { channelsFor } from './channels/service.js';
import { commerceHub } from './commerce/index.js';
import type { ControlPlane } from './core.js';
import type { CliEnvelope, CliOutputMode } from './cli.js';
import type { AssistantDb } from './db/client.js';

const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, x-user-ref, idempotency-key, if-match, if-none-match',
};

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function jsonCors(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: CORS_HEADERS });
}

/**
 * Paid image requests are claimed per ControlPlane instance. The commerce store
 * remains the durable completed-result replay; this map closes the async gap
 * between its check and save operations. It is intentionally process-local.
 */
const imageGenerationInFlight = new WeakMap<ControlPlane, Map<string, { digest: string; promise: Promise<unknown> }>>();

export interface OfficePlatformServices {
  audit: ToolingAuditLog;
  tooling: ToolingAndKnowledgeHub;
  memory: MemoryVaultService;
  promptApps: PromptAppService;
  connectors: OfficeConnectorHost;
  ecosystem: EcosystemDelegatorHub;
  plugins: PluginHost;
  realtime: RealtimeService;
  pairing: PairingService;
  persistence: OfficePersistenceBridge;
  questions: Map<string, Array<{
    question_id: string;
    prompt: string;
    redacted_prompt: string;
    sensitivity: 'public' | 'personal' | 'sensitive' | 'private';
    options: Array<{ option_id: string; label: string; description?: string; recommended?: boolean }>;
    allow_freeform: boolean;
    selected_option_id?: string;
    status: 'pending' | 'answered' | 'expired';
  }>>;
}

export async function attachOfficeDb(services: OfficePlatformServices, db: AssistantDb, owner?: string): Promise<void> {
  await services.persistence.attach(db, services, owner);
  if (services.memory instanceof OfficeMemoryFacade) {
    await services.memory.governance.attach(db);
    for (const row of await db.select({ ref: assistantMemories.memoryRef, owner: assistantMemories.ownerRef }).from(assistantMemories)) {
      services.memory.owners.set(row.ref, row.owner);
      if ((!owner || row.owner === owner) && !services.memory.governance.hasHistory(row.owner, row.ref)) {
        const m = services.memory.getMemory(row.owner, row.ref);
        services.memory.governance.publish(row.owner, row.ref, m.redacted_preview, { ...m }, m.sensitivity !== 'public');
      }
    }
  }
  if (services.promptApps instanceof OfficePromptFacade && services.memory instanceof OfficeMemoryFacade) {
    for (const row of await db.select({ ref: assistantPromptApps.appRef, owner: assistantPromptApps.ownerRef }).from(assistantPromptApps)) {
      services.promptApps.owners.set(row.ref, row.owner);
      if ((!owner || row.owner === owner) && !services.memory.governance.hasHistory(row.owner, row.ref)) {
        const app = services.promptApps.getPromptApp(row.owner, row.ref);
        services.memory.governance.publish(row.owner, row.ref, app.name, { ...app });
      }
    }
    await services.memory.governance.settle();
  }
  await services.pairing.attach(db);
}

export function createOfficePlatformServices(owner = 'yeisme', pluginItems?: Map<string, import('./plugins/index.js').PluginItem>): OfficePlatformServices {
  const audit = new ToolingAuditLog();
  const tooling = new ToolingAndKnowledgeHub({ audit });
  const governance = officeAssetService(pluginItems);
  const memory = new OfficeMemoryFacade(governance, audit);
  const promptApps = new OfficePromptFacade(governance, audit);
  const connectors = createOfficeConnectorHost({
    owner,
    chromeRelay: { token: process.env.PA_CHROME_RELAY_TOKEN ?? 'pa_local_relay_dev_token' },
  });
  const ecosystem = new EcosystemDelegatorHub({
    cloudImageEndpoint: process.env.PA_CLOUD_IMAGE_URL,
  });
  const plugins = new PluginHost({
    ...(pluginItems ? { items: pluginItems } : {}),
    audit: (entry) => {
      audit.append({
        actor: { kind: 'user', ref: entry.owner },
        event_type: entry.event,
        aggregate_kind: 'plugin',
        aggregate_ref: entry.pluginId,
        summary: entry.detail ?? entry.event,
        outcome: entry.event.includes('faulted') ? 'failed' : 'ok',
        detail: { ...(entry.revision !== undefined ? { revision: entry.revision } : {}) },
      });
    },
  });
  const realtime = new RealtimeService();
  const pairing = new PairingService();
  const questions = new Map<string, Array<{
    question_id: string;
    prompt: string;
    redacted_prompt: string;
    sensitivity: 'public' | 'personal' | 'sensitive' | 'private';
    options: Array<{ option_id: string; label: string; description?: string; recommended?: boolean }>;
    allow_freeform: boolean;
    selected_option_id?: string;
    status: 'pending' | 'answered' | 'expired';
  }>>();

  const persistence = new class extends OfficePersistenceBridge {
    override async settle() { await Promise.all([super.settle(), governance.settle()]); }
  }();

  // Seed default ready office prompt apps so a fresh cold-start workbench is immediately productive
  try {
    const builtin = promptApps.createPromptApp(
      owner,
      {
        name: '周报提炼器',
        category: '办公',
        description: '按本周成果与阻塞事项生成结构化周报草稿',
        template: '请按 {{tone}} 语气整理本周进展：\n{{highlights}}',
        fields: [
          { name: 'tone', label: '语气', kind: 'select', options: ['简洁干练', '正式汇报'], default_value: '简洁干练' },
          { name: 'highlights', label: '本周要点', kind: 'textarea', required: true },
        ],
        tool_mode: 'none',
        reasoning_level: 'low',
        incognito: false,
        pinned: true,
      },
      'seed_prompt_app_weekly',
    );
    promptApps.shareBuiltin(builtin.app.app_ref);
  } catch {
    // ignore duplicate seed
  }

  return { audit, tooling, memory, promptApps, connectors, ecosystem, plugins, realtime, pairing, persistence, questions };
}

async function probeMcpEndpoint(services: OfficePlatformServices, server: McpServerItem): Promise<{ ok: boolean; detail: string; auth?: 'none' | 'set' | 'missing' }> {
  const endpoint = services.tooling.getMcpEndpoint(server.server_ref);
  if (!endpoint) {
    return { ok: false, detail: '端点配置缺失，无法探测' };
  }
  if (server.transport === 'stdio') {
    const cmd = endpoint.trim().split(/\s+/)[0] ?? '';
    const resolved = cmd ? Bun.which(cmd) : null;
    return resolved
      ? { ok: true, detail: `本机命令可用（${server.endpoint_label ?? cmd}）`, auth: 'none' }
      : { ok: false, detail: `本机未找到命令：${server.endpoint_label ?? cmd}` };
  }
  let parsed: URL;
  try {
    parsed = new URL(endpoint.includes('://') ? endpoint : `https://${endpoint}`);
  } catch {
    return { ok: false, detail: '端点 URL 无效' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, detail: '仅支持 http / https 端点探测' };
  }
  const host = parsed.hostname.toLowerCase();
  if (host === '169.254.169.254' || host === 'metadata.google.internal') {
    return { ok: false, detail: '目标地址在探测黑名单内' };
  }
  try {
    const res = await fetch(parsed.toString(), { method: 'HEAD', signal: AbortSignal.timeout(3000) });
    return res.status < 500
      ? { ok: true, detail: `端点可达（HTTP ${res.status}）`, auth: server.auth }
      : { ok: false, detail: `端点返回 HTTP ${res.status}` };
  } catch {
    return { ok: false, detail: '探测超时或无法连接端点' };
  }
}

export async function dispatchOfficePlatformRoutes(
  request: Request,
  url: URL,
  owner: string,
  control: ControlPlane,
  services: OfficePlatformServices,
): Promise<Response | undefined> {
  const method = request.method.toUpperCase();
  const locked = control.store.deviceLocked.get(owner) ?? false;
  const ifMatch = request.headers.get('if-match') ?? undefined;
  const idempotencyKey = request.headers.get('idempotency-key') ?? undefined;
  const readJson = async (): Promise<Record<string, unknown>> => {
    try {
      const v = await request.json();
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };

  // 1. Web BFF /v1/office/* compatibility aliases (used by HttpPersonalAssistantTransport)
  if (url.pathname === '/v1/office/memories' && method === 'GET') {
    const res = services.memory.listMemories(owner, {
      query: url.searchParams.get('query') ?? url.searchParams.get('q') ?? undefined,
      tag: url.searchParams.get('tag') ?? undefined,
      locked,
    });
    return jsonCors({ schema: 'assistant.memory_page.v1', memories: res.memories, total: res.memories.length });
  }
  if (url.pathname === '/v1/office/memories' && method === 'POST') {
    const body = await readJson();
    if (control.store.killSwitches.writer) throw new ControlPlaneApiError(503, 'writer_unavailable', 'Writer kill-switch is active.');
    const res = services.memory.createMemory(owner, body as never, idempotencyKey);
    return jsonCors(res, 201);
  }
  const offMemMatch = url.pathname.match(/^\/v1\/office\/memories\/([^/]+)$/);
  if (offMemMatch && method === 'PATCH') {
    const body = await readJson();
    const res = services.memory.patchMemory(owner, decodeURIComponent(offMemMatch[1]!), body as never, ifMatch);
    return jsonCors(res);
  }
  const offMemForget = url.pathname.match(/^\/v1\/office\/memories\/([^/]+)\/forget$/);
  if (offMemForget && method === 'POST') {
    const res = services.memory.forgetMemory(owner, decodeURIComponent(offMemForget[1]!), ifMatch);
    return jsonCors({ memory: { memory_ref: res.memory.memory_ref, state: 'forgotten', content: '', content_redacted: true, revision: res.memory.revision } });
  }

  if (url.pathname === '/v1/office/prompt-apps' && method === 'GET') {
    return jsonCors(services.promptApps.listPromptApps(owner));
  }
  if (url.pathname === '/v1/office/prompt-apps' && method === 'POST') {
    const body = await readJson();
    return jsonCors(services.promptApps.createPromptApp(owner, body as never, idempotencyKey), 201);
  }
  if (url.pathname === '/v1/office/prompt-app-runs' && method === 'GET') {
    const appRef = url.searchParams.get('app_ref');
    const runs = services.promptApps.listRuns(owner).runs.filter((r) => !appRef || r.app_ref === appRef);
    return jsonCors({ runs });
  }
  const offAppRun = url.pathname.match(/^\/v1\/office\/prompt-apps\/([^/]+)\/runs$/);
  if (offAppRun && method === 'POST') {
    const body = await readJson();
    const inputs = (body.inputs && typeof body.inputs === 'object' ? body.inputs : {}) as Record<string, unknown>;
    return jsonCors(services.promptApps.runPromptApp(owner, decodeURIComponent(offAppRun[1]!), inputs, idempotencyKey), 201);
  }
  const offAppExport = url.pathname.match(/^\/v1\/office\/prompt-apps\/([^/]+)\/export$/);
  if (offAppExport && method === 'GET') {
    const app = services.promptApps.getPromptApp(owner, decodeURIComponent(offAppExport[1]!));
    return jsonCors({ schema: 'assistant.prompt_app_export.v1', app });
  }
  if (url.pathname === '/v1/office/prompt-apps/import' && method === 'POST') {
    const body = await readJson();
    const candidate = (body.app && typeof body.app === 'object' ? body.app : body) as Record<string, unknown>;
    try {
      const created = services.promptApps.createPromptApp(owner, candidate as never, idempotencyKey);
      return jsonCors({ apps: [created.app], rejected: [] }, 201);
    } catch (err) {
      return jsonCors({ apps: [], rejected: [err instanceof Error ? err.message : 'invalid_import'] }, 200);
    }
  }

  if (url.pathname === '/v1/office/plugins' && method === 'GET') {
    const plugins = services.plugins.listPlugins(owner).map((p) => ({
      schema: 'assistant.plugin.v1',
      plugin_ref: p.id,
      id: p.id,
      name: p.name ?? p.id,
      version: p.version ?? '0.1.0',
      description: '',
      tier: p.tier,
      state: p.state === 'installed' ? 'disabled' : p.state === 'killed' ? 'blocked' : p.state,
      digest_sha256: p.digest_sha256 ?? '',
      signature_status: p.signature_status ?? 'verified',
      permissions: p.permissions ?? [],
      network_allowlist: p.network_allowlist ?? [],
      credential_refs: [],
      ui_slots: p.ui_slots ?? [],
      revision: p.revision,
      updated_at: p.installed_at,
    }));
    return jsonCors({ plugins });
  }
  const offPluginToggle = url.pathname.match(/^\/v1\/office\/plugins\/([^/]+)$/);
  if (offPluginToggle && method === 'PATCH') {
    if (control.store.killSwitches.writer || control.store.killSwitches.surface) control.assertWritable();
    if (locked) throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before changing plugins.', false, 'unlock_device');
    const body = await readJson();
    const id = decodeURIComponent(offPluginToggle[1]!);
    const rev = ifMatch !== undefined ? Number(ifMatch) : undefined;
    const item = body.enabled === true ? services.plugins.enablePlugin(owner, id, rev) : services.plugins.disablePlugin(owner, id, rev);
    return jsonCors({
      plugin: {
        schema: 'assistant.plugin.v1',
        plugin_ref: item.id,
        id: item.id,
        name: item.name ?? item.id,
        version: item.version ?? '0.1.0',
        tier: item.tier,
        state: item.state,
        digest_sha256: item.digest_sha256 ?? '',
        permissions: item.permissions ?? [],
        revision: item.revision,
        updated_at: item.installed_at,
      },
    });
  }

  if (url.pathname === '/v1/office/artifacts' && method === 'GET') {
    const list = control.artifacts.recent(owner, locked).map((a) => ({
      ...a,
      canvas_mode: a.kind === 'table' ? 'spreadsheet_grid' : a.kind === 'markdown' ? 'none' : 'sandbox_html',
      editable_draft: a.kind === 'markdown' || a.kind === 'table',
      writeback_requires_approval: true,
      revision: 1,
    }));
    return jsonCors({ artifacts: list });
  }
  const offArtSrc = url.pathname.match(/^\/v1\/office\/artifacts\/([^/]+)\/source$/);
  if (offArtSrc && method === 'GET') {
    const ref = decodeURIComponent(offArtSrc[1]!);
    const art = control.store.artifacts.get(ref);
    if (!art || art.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Artifact not found.');
    if (locked && art.sensitivity !== 'public') throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked.');
    return jsonCors({ source: art.preview.excerpt ?? `# ${art.title}` });
  }
  const offArtWb = url.pathname.match(/^\/v1\/office\/artifacts\/([^/]+)\/writeback$/);
  if (offArtWb && method === 'POST') {
    const ref = decodeURIComponent(offArtWb[1]!);
    const art = control.store.artifacts.get(ref);
    if (!art || art.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Artifact not found.');
    const created = control.submitActionIntent(
      owner,
      { origin: 'office_canvas', effect: 'message.send', explicitness: 'explicit', payload: { summary: `写回办公成果：${art.title}` } },
      idempotencyKey,
    );
    return jsonCors({
      preview: {
        artifact_ref: ref,
        intent_ref: created.intent.resource_id,
        risk_tier: created.intent.risk_tier,
        payload_digest: created.intent.payload_digest,
        revision: created.intent.revision,
        summary: created.intent.preview_summary,
      },
    }, 202);
  }

  if (url.pathname === '/v1/office/voice-sessions' && method === 'POST') {
    if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Voice session requires Idempotency-Key.');
    const body = await readJson();
    const ticket = services.realtime.createSession(owner, 'openai_realtime');
    if (locked) services.realtime.onDeviceLockChanged(owner, true);
    const current = services.realtime.list(owner).find((s) => s.session_id === ticket.session_id) ?? ticket;
    return jsonCors({
      session: {
        session_id: current.session_id,
        modality: body.modality === 'omni' ? 'omni' : 'voice',
        state: current.state === 'active' ? 'listening' : current.state,
        barge_in_enabled: true,
        lock_screen_muted: locked,
        ...(current.ephemeral_token_ref ? { ephemeral_token_ref: current.ephemeral_token_ref } : {}),
        expires_at: current.expires_at,
      },
    }, 201);
  }
  const offVoiceInt = url.pathname.match(/^\/v1\/office\/voice-sessions\/([^/]+)\/interrupt$/);
  if (offVoiceInt && method === 'POST') {
    const interrupted = services.realtime.interrupt(owner, decodeURIComponent(offVoiceInt[1]!));
    return jsonCors({
      session: {
        session_id: interrupted.session_id,
        modality: 'voice',
        state: 'interrupted',
        barge_in_enabled: true,
        lock_screen_muted: locked,
        expires_at: interrupted.expires_at,
      },
    });
  }

  if (url.pathname === '/v1/office/agent-questions' && method === 'GET') {
    const thread = url.searchParams.get('thread') ?? '';
    const items = (services.questions.get(`${owner}:${thread}`) ?? []).map((q) =>
      locked && q.sensitivity !== 'public'
        ? { ...q, prompt: q.redacted_prompt, options: [] }
        : q,
    );
    return jsonCors({ questions: items });
  }
  const offQuestionAns = url.pathname.match(/^\/v1\/office\/agent-questions\/([^/]+)\/answer$/);
  if (offQuestionAns && method === 'POST') {
    if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Answering question requires Idempotency-Key.');
    const body = await readJson();
    const thread = String(body.thread ?? '');
    const qid = decodeURIComponent(offQuestionAns[1]!);
    const list = services.questions.get(`${owner}:${thread}`) ?? [];
    const found = list.find((q) => q.question_id === qid);
    if (!found) throw new ControlPlaneApiError(404, 'not_found', 'Question not found.');
    found.selected_option_id = String(body.option_id ?? '');
    found.status = 'answered';
    return jsonCors({ question: found });
  }

  const herdrScreen = url.pathname.match(/^\/v1\/herdr\/panes\/([^/]+)\/screen$/);
  if (herdrScreen && method === 'GET') {
    const paneRef = decodeURIComponent(herdrScreen[1]!);
    const pane = control.store.herdrPanes.get(paneRef);
    if (!pane || pane.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Herdr pane not found.');
    const herdrPaneId = pane.labels?.['herdr.pane_id'];
    if (herdrPaneId && control.herdrWorkspace && !locked) {
      // 真实 herdr 面板：读最近输出（已去 ANSI 的文本），去掉末尾空行
      try {
        const { text } = await control.herdrWorkspace.client.readPane(herdrPaneId, 80);
        const lines = text.replace(/\n+$/, '').split('\n').slice(-80);
        return jsonCors({ pane_ref: pane.pane_ref, cols: 120, rows: lines.length, lines, cursor_line: lines.length - 1, updated_at: new Date().toISOString() });
      } catch (err) {
        return jsonCors({ pane_ref: pane.pane_ref, cols: 80, rows: 1, lines: [], cursor_line: 0, note: `herdr 读屏失败：${err instanceof Error ? err.message : 'unknown'}`, updated_at: pane.last_seen_at });
      }
    }
    return jsonCors({
      pane_ref: pane.pane_ref,
      cols: 80,
      rows: 24,
      lines: [`$ herdr attach ${pane.terminal_id ?? pane.pane_ref}`, `[state=${pane.state} seq=${pane.state_seq}]`, locked ? '[LOCKED REDACTED]' : 'Ready for input.'],
      updated_at: pane.last_seen_at,
    });
  }
  const herdrKeys = url.pathname.match(/^\/v1\/herdr\/panes\/([^/]+)\/keys$/);
  if (herdrKeys && method === 'POST') {
    if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Sending terminal key requires Idempotency-Key.');
    const paneRef = decodeURIComponent(herdrKeys[1]!);
    const pane = control.store.herdrPanes.get(paneRef);
    if (!pane || pane.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Herdr pane not found.');
    const body = await readJson();
    const key = String(body.key ?? 'esc');
    const herdrPaneId = pane.labels?.['herdr.pane_id'];
    if (herdrPaneId && control.herdrWorkspace) {
      if (locked) throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before sending keys.', false, 'unlock_device');
      const herdrKey = key === 'ctrl_c' ? 'ctrl+c' : key;
      if (!HERDR_ALLOWED_KEYS.has(herdrKey)) throw new ControlPlaneApiError(400, 'invalid_argument', `Key not allowed: ${key}.`);
      try {
        await control.herdrWorkspace.client.sendKeys(herdrPaneId, [herdrKey]);
      } catch (err) {
        throw new ControlPlaneApiError(502, 'herdr_unavailable', `herdr rejected the key: ${err instanceof Error ? err.message : 'unknown'}`, true);
      }
      return jsonCors({ pane_ref: paneRef, key, accepted: true, projection_revision: pane.state_seq });
    }
    return jsonCors({ pane_ref: paneRef, key, accepted: true });
  }

  // 2. Ecosystem delegator routes (/v1/ecosystem/*)
  if (url.pathname === '/v1/ecosystem/image-generate' && method === 'POST') {
    if (!resolveExtensionFlagsFromEnv().vertical_media) return withCors(extensionDisabledResponse('vertical_media'));
    // Paid image generation shares the media routes' fail-closed guards:
    // lock-screen 423, writer/surface kill-switch 503, and a mandatory Idempotency-Key
    // so a replayed request can never be charged twice.
    if (control.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before generating images.', false, 'unlock_device');
    }
    control.assertWritable();
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Image generation requires an Idempotency-Key.');
    }
    const body = await readJson();
    const store = commerceHub(control).store;
    const scope = `${owner}:ecosystem_image:${idempotencyKey}`;
    const digest = JSON.stringify(body);
    const idemCheck = store.checkIdempotency<Record<string, unknown>>(scope, digest);
    if (idemCheck.hit) {
      if (idemCheck.conflict) {
        throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different image generation payload.', false, 'reuse_key_only_for_replay');
      }
      return jsonCors({ ...idemCheck.result, replayed: true });
    }
    let claims = imageGenerationInFlight.get(control);
    if (!claims) {
      claims = new Map();
      imageGenerationInFlight.set(control, claims);
    }
    const pending = claims.get(scope);
    if (pending) {
      if (pending.digest !== digest) {
        throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different image generation payload.', false, 'reuse_key_only_for_replay');
      }
      const receipt = await pending.promise;
      return jsonCors({ ...(receipt as Record<string, unknown>), replayed: true });
    }
    // Publish the claim before invoking the downstream provider. The provider may
    // synchronously re-enter this process (for example through an injected runner),
    // so constructing the async IIFE first would leave a paid-execution gap.
    let resolveExecution!: (receipt: Awaited<ReturnType<typeof services.ecosystem.delegateImageGeneration>>) => void;
    let rejectExecution!: (reason?: unknown) => void;
    const execution = new Promise<Awaited<ReturnType<typeof services.ecosystem.delegateImageGeneration>>>((resolve, reject) => {
      resolveExecution = resolve;
      rejectExecution = reject;
    });
    claims.set(scope, { digest, promise: execution });
    execution.then(
      () => { if (claims?.get(scope)?.promise === execution) claims.delete(scope); },
      () => { if (claims?.get(scope)?.promise === execution) claims.delete(scope); },
    );
    void (async () => {
      try {
        const receipt = await services.ecosystem.delegateImageGeneration(body as never);
        store.saveIdempotency(scope, digest, receipt);
        resolveExecution(receipt);
      } catch (error) {
        rejectExecution(error);
      }
    })();
    const receipt = await execution;
    return jsonCors({ ...receipt, replayed: false }, 201);
  }

  // 3. Feishu interactive card callback route (/v1/connectors/feishu/card-callback)
  if (url.pathname === '/v1/connectors/feishu/card-callback' && method === 'POST') {
    const body = await readJson();
    const intentRef = typeof body.intent_ref === 'string' ? body.intent_ref : '';
    const intent = intentRef ? control.store.actionIntents.get(intentRef) : undefined;
    const target = intent && intent.owner_ref === owner
      ? {
          intent_ref: intent.resource_id,
          revision: intent.revision,
          payload_digest: intent.payload_digest,
          risk_tier: (intent.risk_tier === 0 ? 1 : intent.risk_tier) as 1 | 2 | 3,
          status: intent.status,
          ...(intent.approval_expires_at ? { approval_expires_at: intent.approval_expires_at } : {}),
        }
      : undefined;
    const result = await services.connectors.feishu.handleCardAction(target, body as never, async () => {
      if (intent) {
        intent.status = 'succeeded';
        intent.revision += 1;
      }
      return { kind: 'ok' as const };
    });
    return jsonCors(result, result.error?.status ?? 200);
  }

  // 3b. Feishu outbound route (/v1/connectors/feishu/outbound) — per-owner adapter & credentials
  if (url.pathname === '/v1/connectors/feishu/outbound' && method === 'POST') {
    control.assertWritable();
    const body = await readJson();
    const key = idempotencyKey || (typeof body.idempotency_key === 'string' ? body.idempotency_key : '');
    if (!key) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Feishu outbound actions require an Idempotency-Key.');
    }
    const dryRun = body.dry_run === true;
    const adapter = channelsFor(control).feishuAdapterFor(owner);
    const result = await adapter.sendOutbound(
      {
        action: body.action as never,
        identity: body.identity as never,
        idempotency_key: key,
        chat_id: typeof body.chat_id === 'string' ? body.chat_id : undefined,
        text: typeof body.text === 'string' ? body.text : undefined,
        task: body.task && typeof body.task === 'object' ? (body.task as never) : undefined,
        calendar: body.calendar && typeof body.calendar === 'object' ? (body.calendar as never) : undefined,
      },
      { dry_run: dryRun },
    );
    services.audit.append({
      actor: { kind: 'user', ref: owner },
      event_type:
        result.status === 'sent' || result.status === 'dry_run'
          ? 'connector.outbound'
          : result.status === 'unknown'
            ? 'connector.send_unknown'
            : 'connector.send_denied',
      aggregate_kind: 'connector',
      aggregate_ref: adapter.connector_ref,
      summary: `Feishu outbound ${result.action} -> ${result.status}`,
      outcome: result.status === 'sent' || result.status === 'dry_run' ? 'ok' : result.status === 'unknown' ? 'unknown' : 'denied',
      detail: { action: result.action, identity: result.identity, status: result.status },
    });
    return jsonCors(result, result.status === 'unknown' ? 202 : 200);
  }

  // 4. Canonical T4 routes (/v1/stats/rollup, /v1/skills*, /v1/mcp-servers*, /v1/bots/*/tools*, /v1/connector-frameworks, /v1/memories*, /v1/prompt-apps*)
  // Note: /v1/connectors GET is merged in ControlPlane.listConnectors, while POST/DELETE /v1/connectors* go through tooling when created via framework setup.
  if (url.pathname !== '/v1/connectors' || method === 'POST') {
    const t4Res = await handleOfficeToolingAndConnectorRoutes(request, url, owner, {
      tooling: services.tooling,
      memory: services.memory,
      promptApps: services.promptApps,
      mcpProbe: (server) => probeMcpEndpoint(services, server),
      statsSource: (targetOwner) => {
        const snap = control.snapshot(targetOwner);
        const allApprovals = [...control.store.approvals.values()].filter((a) => a.owner_ref === targetOwner);
        const waitMsByRun = new Map<string, number>();
        for (const a of allApprovals) {
          if (a.status !== 'pending') {
            const diff = Date.parse(a.updated_at) - Date.parse(a.created_at);
            if (Number.isFinite(diff) && diff >= 0) waitMsByRun.set(a.run_ref, diff);
          }
        }
        const terminal = new Set(['completed', 'failed', 'cancelled', 'permission_denied']);
        return {
          source: {
            runs: snap.runs.map((r) => {
              const steps = control.store.runSteps.get(r.ref) ?? [];
              const tools = steps
                .filter((s) => s.tool_name || s.kind === 'tool_call')
                .map((s) => ({
                  kind: 'builtin' as const,
                  name: s.tool_name ?? s.title.slice(0, 60),
                  failed: s.status === 'failed',
                  bot_ref: r.bot_ref,
                  at: s.started_at ?? r.created_at,
                }));
              const waitMs = waitMsByRun.get(r.ref);
              return {
                run_ref: r.ref,
                status: r.status,
                started_at: r.created_at,
                ...(terminal.has(r.status) ? { finished_at: r.updated_at } : {}),
                ...(r.bot_ref ? { bot_ref: r.bot_ref } : {}),
                runtime_kind: r.runtime_kind ?? runtimeKindFromRef(r.runtime_ref) ?? 'pa_native',
                ...(r.team_ref ? { team_ref: r.team_ref } : {}),
                ...(waitMs !== undefined ? { approval_wait_ms: waitMs } : {}),
                ...(tools.length ? { tools } : {}),
              };
            }),
            todos: snap.todos.map((t) => ({
              todo_ref: t.todo_ref,
              status: t.status,
              created_at: t.created_at,
              ...(t.status === 'done' ? { completed_at: t.updated_at } : {}),
            })),
            decisions: [
              ...allApprovals
                .filter((a) => a.status !== 'pending')
                .map((a) => ({ decision_ref: a.ref, decided_at: a.updated_at })),
              ...snap.proposals
                .filter((p) => p.decision)
                .map((p) => ({ decision_ref: p.proposal_ref, decided_at: p.decision!.decided_at })),
            ],
          },
          connectors: control.listConnectors(targetOwner).map((c) => ({
            connector_ref: c.connector_ref,
            platform: c.platform,
            display_name: c.display_name,
            last_active_at: c.last_seen_at,
          })),
        };
      },
    });
    if (t4Res) return withCors(t4Res);
  }

  // 5. Canonical T5 routes (/v1/plugins*, /v1/realtime/sessions*, /v1/multimodal/vision-extract, /v1/pairing/*)
  const t5Res = await handlePluginAndRealtimeRoutes(request, url, owner, {
    realtime: services.realtime,
    pairing: services.pairing,
    pluginHost: services.plugins,
  });
  if (t5Res) return withCors(t5Res);

  return undefined;
}

export async function runOfficePluginCli(
  sub: string,
  positionals: string[],
  flags: Record<string, string | boolean>,
  mode: CliOutputMode,
  services: OfficePlatformServices,
  owner: string,
): Promise<CliEnvelope> {
  const res = await executePluginCliCommand(sub, positionals, flags, mode, services.plugins, owner);
  if (!res.ok) {
    throw new ControlPlaneApiError(400, res.error?.code ?? 'plugin_error', res.error?.message ?? 'Plugin command failed.', false, 'pa plugin list');
  }
  const list = Array.isArray(res.data) ? res.data : undefined;
  return {
    spec_version: '1.0',
    mode,
    command: `plugin.${sub}`,
    status: 'success',
    summary: list ? `Listed ${list.length} plugin(s).` : `Executed plugin ${sub} successfully.`,
    facts: {
      subcommand: sub,
      ...(list ? { plugin_count: list.length } : {}),
    },
    ...(list
      ? {
          list_resource: 'plugins',
          list_rows: list.map((p: { id: string; tier: string; state: string; revision: number }) => ({
            id: p.id,
            columns: [`tier=${p.tier}`, `state=${p.state}`, `rev=${p.revision}`],
            facts: { tier: p.tier, state: p.state, revision: p.revision },
          })),
        }
      : {}),
    actions: [{ name: 'next', command: 'pa plugin list' }],
    data: (list ? { plugins: list } : (res.data as Record<string, unknown>)) ?? {},
  };
}
