import { growthActions, isGrowthAction } from './commerce/growth-action-defs.js';
import { isResearchAction, researchActions } from './research/actions.js';
import { sanitizePackValue } from '../../packages/contracts/src/pack-redaction.js';
import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { resolveDecisionFile } from './decisions/paths.js';
import { decisionActions, isDecisionAction } from './decisions/actions.js';
import { ApiHttpClient, ApiError } from '../../packages/api-client/src/http.js';
import { ControlPlaneApiError } from './core.js';
import type { JsonRpcRequest, JsonRpcResponse, PersonalAssistantMcpServer } from './mcp.js';
import { ACTION_CATALOG, type ActionDescriptor } from './team-playbooks.js';
import type { SwarmBoardPostResult, SwarmSituationalBrief, SwarmViewProjection } from '../../packages/contracts/src/swarm-blackboard.js';
import type { CliEnvelope } from './cli.js';

// Actions whose `pa ...` form is served by the generic catalog bridge (no hand-written CLI branch).
const BRIDGED = /^(asset\.|skill\.asset\.|connector\.link\.|inbox\.|notice\.|queue\.|workspace\.|stats\.|steward\.set_bot$|bot\.(resident\.set|archive|restore|continuity\.get|handoff|handoff\.decide|memory\.grant|memory\.revoke)$|todo\.(reassign|bulk_dispatch|suggest_assignees)$|pane\.(set|layout|list)$)/;
const RESERVED_FLAGS = new Set(['json', 'agent', 'events', 'explain', 'all', 'owner', 'help', 'params', 'idempotency-key', 'confirm-digest']);
const LIST_PARAMS = new Set(['tags', 'order', 'pinned', 'item_ids', 'todo_refs', 'permissions', 'network_allowlist', 'uris', 'refs']);

export function cliWords(cli: string): string[] {
  const out: string[] = [];
  for (const token of cli.split(/\s+/).slice(1)) {
    if (token.startsWith('-') || token.startsWith('<') || token.startsWith('"')) break;
    out.push(token);
  }
  return out;
}

export function resolveBridgedAction(positionals: string[]): { descriptor: ActionDescriptor; rest: string[] } | undefined {
  let best: { descriptor: ActionDescriptor; rest: string[]; len: number } | undefined;
  for (const d of ACTION_CATALOG) {
    if (!BRIDGED.test(d.action)) continue;
    const words = cliWords(d.cli_equivalent);
    if (words.length === 0 || words.some((w, i) => positionals[i] !== w)) continue;
    if (!best || words.length > best.len) best = { descriptor: d, rest: positionals.slice(words.length), len: words.length };
  }
  return best;
}

function coerce(key: string, raw: string | boolean): unknown {
  if (typeof raw === 'boolean') return raw;
  if (LIST_PARAMS.has(key) && !raw.trim().startsWith('[')) return raw.split(',').map((x) => x.trim()).filter(Boolean);
  if (raw === 'true' || raw === 'false') return raw === 'true';
  if (raw === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  if (raw.startsWith('[') || raw.startsWith('{')) { try { return JSON.parse(raw); } catch { return raw; } }
  return raw;
}

export async function runBridgedCliAction(
  mcp: PersonalAssistantMcpServer,
  owner: string,
  mode: CliEnvelope['mode'],
  positionals: string[],
  flags: Record<string, string | boolean>,
): Promise<CliEnvelope | undefined> {
  const hit = resolveBridgedAction(positionals);
  if (!hit) return undefined;
  const { descriptor, rest } = hit;
  let params: Record<string, unknown> = {};
  if (typeof flags.params === 'string') {
    try { params = JSON.parse(flags.params) as Record<string, unknown>; } catch { throw new ControlPlaneApiError(400, 'invalid_argument', '--params must be valid JSON.', false, descriptor.cli_equivalent); }
  }
  for (const [flag, value] of Object.entries(flags)) {
    if (RESERVED_FLAGS.has(flag)) continue;
    const key = flag.replace(/-/g, '_');
    params[key] = coerce(key, value);
  }
  const unfilled = descriptor.required_params.filter((p) => params[p] === undefined);
  if (unfilled.length === 1 && LIST_PARAMS.has(unfilled[0]!) && rest.length > 0) {
    const listKey = unfilled[0]!;
    const collected: string[] = [];
    for (const token of rest) {
      const coerced = coerce(listKey, token);
      if (Array.isArray(coerced)) collected.push(...coerced.map(String));
      else collected.push(String(coerced));
    }
    params[listKey] = collected;
  } else {
    rest.forEach((value, i) => { const key = unfilled[i]; if (key) params[key] = coerce(key, value); });
  }
  for (const reqKey of descriptor.required_params) {
    const val = params[reqKey];
    if (val === undefined || val === null || val === '' || (Array.isArray(val) && val.length === 0)) {
      throw new ControlPlaneApiError(
        400,
        'missing_argument',
        `Missing required parameter "${reqKey}" for ${descriptor.action}.`,
        false,
        descriptor.cli_equivalent,
      );
    }
  }
  const idempotency_key = typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined;
  const confirm_digest = typeof flags['confirm-digest'] === 'string' ? flags['confirm-digest'] : undefined;
  const res = await mcp.execute(owner, { action: descriptor.action, params, idempotency_key, confirm_digest });
  if (descriptor.action.startsWith('asset.')) {
    return buildAssetCliEnvelope(descriptor, mode, res);
  }
  return {
    spec_version: '1.0',
    mode,
    command: descriptor.action,
    status: 'success',
    summary: `Executed ${descriptor.action} (digest=${res.digest_sha256_16}).`,
    facts: { action: res.action, digest_sha256_16: res.digest_sha256_16, status: res.status },
    evidence: [`action:${res.action}`],
    actions: [{ name: 'next', command: 'pa mcp search' }],
    data: res as unknown as Record<string, unknown>,
  };
}

export async function runSwarmCli(
  mcp: PersonalAssistantMcpServer | undefined, owner: string, mode: CliEnvelope['mode'],
  positionals: string[], flags: Record<string, string | boolean>,
): Promise<CliEnvelope> {
  const [, sub, ...rest] = positionals;
  const descriptor = ACTION_CATALOG.find((item) => item.action === `swarm.${sub}`);
  if (!descriptor) throw new ControlPlaneApiError(400, 'unknown_command', 'Unknown swarm command.', false, 'pa help');
  const command = descriptor.action;
  const params: Record<string, unknown> = {};
  if (rest.length !== (command === 'swarm.brief' ? 0 : 1)) {
    throw new ControlPlaneApiError(400, 'missing_argument', 'Unexpected or missing team reference.', false, descriptor.cli_equivalent);
  }
  if (rest.length) params.team_ref = rest[0];
  for (const [flag, value] of Object.entries(flags)) {
    if (['owner', 'json', 'agent', 'events', 'explain', 'all', 'idempotency-key'].includes(flag)) continue;
    const key = flag === 'team' ? 'team_ref' : flag.replace(/-/g, '_');
    if (![...descriptor.required_params, ...descriptor.optional_params].includes(key) || params[key] !== undefined) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Unexpected swarm option.', false, descriptor.cli_equivalent);
    }
    if (key === 'compact' || key === 'wake_mentions') {
      if (value !== true && value !== 'true' && value !== 'false') {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'Expected a boolean flag.', false, descriptor.cli_equivalent);
      }
      params[key] = value !== 'false';
    } else {
      if (typeof value !== 'string' || !value.trim()) {
        throw new ControlPlaneApiError(400, 'missing_argument', 'Expected a non-empty option value.', false, descriptor.cli_equivalent);
      }
      params[key] = value;
    }
  }
  if (command === 'swarm.post' && !params.body) {
    throw new ControlPlaneApiError(400, 'missing_argument', '--body is required.', false, descriptor.cli_equivalent);
  }
  const key = flags['idempotency-key'];
  if (key !== undefined && (typeof key !== 'string' || !key.trim())) {
    throw new ControlPlaneApiError(400, 'missing_argument', '--idempotency-key requires a value.');
  }
  const input = { action: command, params };
  const result = mcp
    ? await mcp.execute(owner, { ...input, idempotency_key: key })
    : await executeActionOnServer(owner, input, key);
  const envelope: CliEnvelope = {
    spec_version: '1.0', mode, command, status: 'success', data: result.data as Record<string, unknown>,
    actions: [{ name: 'next', command: 'pa swarm brief --compact' }],
  };
  if (command === 'swarm.brief') {
    const brief = result.data as SwarmSituationalBrief;
    envelope.summary = `Swarm brief: ${brief.active_teams.length} visible teams, ${brief.pending_human_gates.total} pending human gates.`;
    envelope.facts = { active_teams: brief.active_teams.length, pending_gates: brief.pending_human_gates.total, compact: brief.compact, redacted: brief.redacted };
  } else if (command === 'swarm.view') {
    const view = result.data as SwarmViewProjection;
    envelope.summary = `${view.display_name}: ${view.summary.worker_count} workers, ${view.summary.board_message_count} board messages.`;
    envelope.facts = { team_ref: view.team_ref, state: view.state, workers: view.summary.worker_count, blocked: view.summary.blocked_count };
  } else {
    const post = result.data as SwarmBoardPostResult;
    envelope.summary = `Board message ${post.seq_label} on ${post.team_ref}.`;
    envelope.facts = { team_ref: post.team_ref, seq: post.seq, replayed: post.replayed ?? false, woken: post.woken_bots?.filter((b) => b.status === 'enqueued').length ?? 0 };
  }
  return envelope;
}

export function executeActionOnServer(owner: string, input: { action: string; params: Record<string, unknown> }, key?: string) {
  return postToControlPlane<Awaited<ReturnType<PersonalAssistantMcpServer['execute']>>>(owner, '/v1/application/command', input, key);
}

export const executeSwarmOnServer = executeActionOnServer;

// Running-server actions share the HTTP owner's data and idempotency records.
export async function handleCliMcpRpc(mcp: PersonalAssistantMcpServer, req: JsonRpcRequest, owner: string, standalone: boolean) {
  const args = req.params?.arguments as Record<string, unknown> | undefined;
  const swarmResource = req.method === 'resources/read' && req.params?.uri === 'pa://swarm/brief';
  const liveAction = req.method === 'tools/call' && req.params?.name === 'pa.execute'
    && typeof args?.action === 'string' && (args.action.startsWith('swarm.') || isDecisionAction(args.action) || isResearchAction(args.action) || isGrowthAction(args.action));
  const decisionSearch = req.method === 'tools/call' && req.params?.name === 'pa.search'
    && typeof args?.query === 'string' && /decision/i.test(args.query);
  if (!standalone || req.id == null || !(swarmResource || liveAction || decisionSearch)) return mcp.handleRpc(req, owner);
  try {
    return await postToControlPlane<JsonRpcResponse>(owner, '/v1/mcp', req);
  } catch (err) {
    if (!(err instanceof ControlPlaneApiError)) throw err;
    return { jsonrpc: '2.0', id: req.id, error: { code: -32000, message: err.message, data: { status: err.status, code: err.code } } };
  }
}

async function postToControlPlane<T>(owner: string, path: string, body: unknown, key?: string) {
  const http = new ApiHttpClient({
    baseUrl: process.env.PA_BASE_URL || process.env.PA_API_ORIGIN || `http://127.0.0.1:${process.env.PORT ?? process.env.PA_PORT ?? 28878}`,
    defaultHeaders: { 'X-User-Ref': owner },
    bearerToken: process.env.PA_DEPLOY_SESSION_TOKEN,
  });
  try {
    return await http.post<T>(path, body, { idempotencyKey: key });
  } catch (err) {
    if (err instanceof ApiError) {
      throw new ControlPlaneApiError(err.status, err.code, err.status === 0 ? 'Cannot reach the Lares control plane.' : err.message,
        err.retryable, err.status === 0 ? 'Check PA_BASE_URL and inspect the board before retrying.' : err.hint);
    }
    throw err;
  }
}

function buildAssetCliEnvelope(
  descriptor: ActionDescriptor,
  mode: CliEnvelope['mode'],
  res: Awaited<ReturnType<PersonalAssistantMcpServer['execute']>>,
): CliEnvelope {
  const payload = (res.data ?? {}) as Record<string, unknown>;
  const baseData = res as unknown as Record<string, unknown>;

  if (descriptor.action === 'asset.link') {
    const items = Array.isArray(payload.items) ? (payload.items as Array<{ ref: string; uri: string; markdown: string; title: string }>) : [];
    const firstUri = items[0]?.uri;
    return {
      spec_version: '1.0',
      mode,
      command: descriptor.action,
      status: 'success',
      summary: `Minted ${items.length} opaque asset link(s).`,
      facts: {
        action: res.action,
        count: items.length,
        ...(firstUri ? { primary_uri: firstUri } : {}),
        digest_sha256_16: res.digest_sha256_16,
      },
      list_resource: 'links',
      list_rows: items.map((item) => ({
        id: item.ref,
        columns: [item.uri, item.title],
        facts: { uri: item.uri, title: item.title },
      })),
      evidence: items.map((item) => item.uri),
      confidence: 0.99,
      actions: [{ name: 'next', command: firstUri ? `pa asset resolve ${firstUri}` : 'pa asset search' }],
      data: baseData,
    };
  }

  if (descriptor.action === 'asset.resolve') {
    const items = Array.isArray(payload.items)
      ? (payload.items as Array<{ uri: string; ref?: string; status: string; kind?: string; title?: string; mime?: string; error_code?: string }>)
      : [];
    const resolvedCount = items.filter((i) => i.status === 'resolved').length;
    const lockedCount = items.filter((i) => i.status === 'locked').length;
    const blockedCount = items.filter((i) => i.status === 'sensitive_blocked').length;
    const firstResolved = items.find((i) => i.status === 'resolved');
    return {
      spec_version: '1.0',
      mode,
      command: descriptor.action,
      status: 'success',
      summary: `Resolved ${resolvedCount}/${items.length} opaque asset URI(s).`,
      facts: {
        action: res.action,
        total: items.length,
        resolved_count: resolvedCount,
        locked_count: lockedCount,
        blocked_count: blockedCount,
        ...(typeof payload.device_locked === 'boolean' ? { device_locked: payload.device_locked } : {}),
        digest_sha256_16: res.digest_sha256_16,
      },
      list_resource: 'assets',
      list_rows: items.map((item) => ({
        id: item.ref ?? item.uri,
        columns: [
          `status=${item.status}`,
          ...(item.kind ? [`kind=${item.kind}`] : []),
          ...(item.title ? [item.title] : []),
          item.uri,
        ],
        facts: {
          uri: item.uri,
          status: item.status,
          ...(item.kind ? { kind: item.kind } : {}),
          ...(item.mime ? { mime: item.mime } : {}),
          ...(item.error_code ? { error_code: item.error_code } : {}),
        },
      })),
      evidence: items.map((i) => i.uri),
      confidence: 0.98,
      ...(lockedCount > 0 ? { risks: [`${lockedCount} asset(s) redacted because the device is locked.`] } : {}),
      actions: [{ name: 'next', command: firstResolved ? `pa asset read ${firstResolved.uri}` : 'pa asset search' }],
      data: baseData,
    };
  }

  if (descriptor.action === 'asset.read') {
    const uri = typeof payload.uri === 'string' ? payload.uri : '';
    const ref = typeof payload.ref === 'string' ? payload.ref : '';
    const mime = typeof payload.mime === 'string' ? payload.mime : 'application/octet-stream';
    const sizeBytes = typeof payload.size_bytes === 'number' ? payload.size_bytes : 0;
    const truncated = Boolean(payload.truncated);
    const redacted = Boolean(payload.redacted);
    const encoding = typeof payload.encoding === 'string' ? payload.encoding : 'utf-8';
    return {
      spec_version: '1.0',
      mode,
      command: descriptor.action,
      status: 'success',
      summary: `Read ${sizeBytes} byte(s) from ${uri || ref} (${mime}${truncated ? ', truncated' : ''}${redacted ? ', redacted' : ''}).`,
      facts: {
        action: res.action,
        uri,
        ref,
        mime,
        size_bytes: sizeBytes,
        encoding,
        truncated,
        redacted,
        digest_sha256_16: res.digest_sha256_16,
      },
      evidence: [uri || ref].filter(Boolean),
      confidence: 0.99,
      ...(redacted ? { risks: ['Sensitive secrets were redacted from the returned text excerpt.'] } : {}),
      actions: [{ name: 'next', command: uri ? `pa asset resolve ${uri}` : 'pa asset search' }],
      data: baseData,
    };
  }

  if (descriptor.action === 'asset.search') {
    const items = Array.isArray(payload.items)
      ? (payload.items as Array<{ uri: string; ref?: string; status: string; kind?: string; artifact_kind?: string; domain?: string; title?: string }>)
      : [];
    const total = typeof payload.total === 'number' ? payload.total : items.length;
    const firstUri = items[0]?.uri;
    return {
      spec_version: '1.0',
      mode,
      command: descriptor.action,
      status: 'success',
      summary: `Found ${total} owned asset(s).`,
      facts: {
        action: res.action,
        total,
        returned: items.length,
        digest_sha256_16: res.digest_sha256_16,
      },
      list_resource: 'assets',
      list_rows: items.map((item) => ({
        id: item.ref ?? item.uri,
        columns: [
          `status=${item.status}`,
          ...(item.artifact_kind ? [`kind=${item.artifact_kind}`] : item.domain ? [`domain=${item.domain}`] : []),
          ...(item.title ? [item.title] : []),
          item.uri,
        ],
        facts: {
          uri: item.uri,
          status: item.status,
          ...(item.kind ? { kind: item.kind } : {}),
          ...(item.artifact_kind ? { artifact_kind: item.artifact_kind } : {}),
          ...(item.domain ? { domain: item.domain } : {}),
        },
      })),
      evidence: items.slice(0, 10).map((i) => i.uri),
      confidence: 0.96,
      actions: [{ name: 'next', command: firstUri ? `pa asset resolve ${firstUri}` : 'pa capabilities' }],
      data: baseData,
    };
  }

  // asset.organize
  const artifact = (payload.artifact ?? {}) as { artifact_ref?: string; revision?: number; collection?: string; tags?: string[] };
  const agentUri = typeof payload.agent_uri === 'string' ? payload.agent_uri : '';
  return {
    spec_version: '1.0',
    mode,
    command: descriptor.action,
    status: 'success',
    summary: `Organized artifact ${artifact.artifact_ref ?? ''} (revision=${artifact.revision ?? 1}).`,
    facts: {
      action: res.action,
      ...(artifact.artifact_ref ? { artifact_ref: artifact.artifact_ref } : {}),
      ...(agentUri ? { agent_uri: agentUri } : {}),
      ...(artifact.revision !== undefined ? { revision: artifact.revision } : {}),
      ...(artifact.collection ? { collection: artifact.collection } : {}),
      digest_sha256_16: res.digest_sha256_16,
    },
    evidence: [artifact.artifact_ref ?? '', agentUri].filter(Boolean),
    confidence: 0.99,
    actions: [{ name: 'next', command: agentUri ? `pa asset resolve ${agentUri}` : 'pa asset search' }],
    data: baseData,
  };
}

async function readDecisionFlag(value: string, asInput: boolean) {
  if (!value.startsWith('@')) return asInput ? value : parseDecisionJson(value);
  const real = await resolveDecisionFile(value.slice(1));
  const info = await stat(real);
  if (!info.isFile() || info.size > 20 * 1024 * 1024) {
    throw new ControlPlaneApiError(400, 'invalid_file', 'Expected a regular input file of at most 20 MiB.');
  }
  const mime =
    ({
      '.mp4': 'video/mp4',
      '.m4v': 'video/mp4',
      '.mov': 'video/quicktime',
      '.mkv': 'video/x-matroska',
      '.webm': 'video/webm',
      '.pdf': 'application/pdf',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
    } as Record<string, string>)[extname(real).toLowerCase()];
  if (asInput && mime) {
    return [{ type: 'inline_data', mime_type: mime, data_base64: (await readFile(real)).toString('base64') }];
  }
  const valueFromFile = await readFile(real, 'utf8');
  return asInput ? valueFromFile : parseDecisionJson(valueFromFile);
}
function parseDecisionJson(value: string) {
  try {
    return JSON.parse(value);
  } catch {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Expected valid JSON.');
  }
}

export async function runDecisionCli(
  mcp: PersonalAssistantMcpServer | undefined,
  owner: string,
  mode: CliEnvelope['mode'],
  words: string[],
  flags: Record<string, string | boolean>,
): Promise<CliEnvelope> {
  const [group, verb, ref] = words;
  const action = group === 'video' ? 'video.decision.' + (verb === 'decide' ? 'analyze' : verb) : 'decision.' + verb;
  const def = decisionActions.find((d) => d.action === action);
  if (!def) throw new ControlPlaneApiError(400, 'unknown_command', 'Unknown decision command.');
  const params: Record<string, unknown> = {};
  if (ref) params.plan_ref = ref;
  if (words.length > (def.required.includes('plan_ref') ? 3 : 2)) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Unexpected positional argument.');
  }
  for (const [flag, value] of Object.entries(flags)) {
    if (RESERVED_FLAGS.has(flag)) continue;
    const key = flag.replaceAll('-', '_');
    if (!Object.hasOwn(def.schema.properties ?? {}, key)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Unknown decision option.');
    }
    if (['source', 'questions', 'input', 'rulings', 'custom_rubric'].includes(key)) {
      if (typeof value !== 'string') {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'Expected an option value.');
      }
      params[key] = await readDecisionFlag(value, key === 'input');
    } else params[key] = key === 'if_match' ? String(value) : coerce(key, value);
  }
  const supplied = flags['idempotency-key'];
  if (supplied !== undefined && (typeof supplied !== 'string' || !supplied.trim())) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Expected an idempotency key.');
  }
  const key = supplied ?? (def.required.length ? crypto.randomUUID() : undefined);
  const result = mcp
    ? await mcp.execute(owner, { action, params, idempotency_key: key })
    : await executeActionOnServer(owner, { action, params }, key);
  const data = result.data as Record<string, unknown>;
  const facts: Record<string, string | number | boolean> = {};
  for (
    const field of ['ready', 'model', 'batches', 'latency_ms', 'plan_ref', 'version', 'status', 'reconcile_required']
  ) {
    const v = data[field];
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') facts[field] = v;
  }
  if (action === 'decision.evaluate' && data.results) {
    for (
      const [name, result] of Object.entries(
        data.results as Record<string, import('../../packages/contracts/src/gemini-decisions.js').DecisionResultItem>,
      )
    ) {
      const prefix = 'result.' + encodeURIComponent(name).replaceAll('.', '%2E');
      facts[prefix + '.confidence'] = result.confidence;
      facts[prefix + '.' + result.type] = result.type === 'choice'
        ? result.choice
        : result.type === 'score'
        ? result.score
        : result.noul;
    }
  }
  if (Array.isArray(data.presets)) facts.preset_count = data.presets.length;
  if (key) facts.idempotency_key = key;
  return {
    spec_version: '1.0',
    mode,
    command: action,
    status: data.status === 'unknown' ? 'partial' : 'success',
    summary: def.title + (data.status ? ' (' + data.status + ')' : data.ready === false ? ' (unconfigured)' : ''),
    data,
    facts,
  };
}

export async function runResearchCli(
  mcp: PersonalAssistantMcpServer | undefined,
  owner: string,
  mode: CliEnvelope['mode'],
  words: string[],
  flags: Record<string, string | boolean>,
): Promise<CliEnvelope> {
  const def = [...growthActions, ...researchActions].find(d => cliWords(d.cli).every((w, i) => words[i] === w));
  if (!def) throw new ControlPlaneApiError(400, 'unknown_command', 'Unknown command.');
  const params = typeof flags.params === 'string' ? await readDecisionFlag(flags.params, false) : {};
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Expected a parameter object.');
  }
  const args: Record<string, unknown> = { ...params };
  const extra = words.slice(cliWords(def.cli).length);
  if (extra.length) {
    const field = /<([a-z_]+)>/.exec(def.cli)?.[1];
    if (!field || extra.length !== 1) throw new ControlPlaneApiError(400, 'invalid_argument', 'Unexpected positional argument.');
    args[field] = extra[0];
  }
  for (const [flag, value] of Object.entries(flags)) {
    if (RESERVED_FLAGS.has(flag)) continue;
    const key = flag.replaceAll('-', '_');
    if (!Object.hasOwn(def.schema.properties ?? {}, key)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Unknown option: ' + flag);
    }
    args[key] = coerce(key, value);
  }
  const provided = flags['idempotency-key'];
  if (provided !== undefined && (typeof provided !== 'string' || !provided.trim())) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Expected an idempotency key.');
  }
  const key = provided ?? (def.mutating ? crypto.randomUUID() : undefined);
  const action = def.action;
  const result = mcp
    ? await mcp.execute(owner, { action, params: args, idempotency_key: key })
    : await executeActionOnServer(owner, { action, params: args }, key);
  // Webhook URLs may carry credentials in the path as well as the query.
  const clean = JSON.parse(JSON.stringify(result.data, (k, v) => {
    if (k === 'outbound_webhook_url') return '[REDACTED]';
    if (typeof v === 'string') {
      return v.replace(/([?&](?:key|token|sig|signature|auth|secret|api_key)=)[^&\s]+/gi, '$1[REDACTED]');
    }
    return v;
  }));
  const data = sanitizePackValue(clean) as Record<string, unknown>;
  const facts: Record<string, string | number | boolean> = {};
  for (
    const field of [
      'plan', 'share_ref', 'trial_runs_used', 'audit_chain_valid', 'total_saved_usd', 'pack_id',
      'bundle_ref',
      'matrix_ref',
      'watch_ref',
      'venture_ref',
      'total',
      'ok_count',
      'total_urls',
      'status',
      'state',
      'scoring_engine',
      'goal_ref',
      'llm_tokens_used',
      'goal_title',
      'approval_digest',
      'artifact_ref',
      'bot_name',
    ]
  ) {
    const v = data[field];
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') facts[field] = v;
  }
  if (key) facts.idempotency_key = key;
  const envelope: CliEnvelope = {
    spec_version: '1.0',
    mode,
    command: action,
    status: data.status === 'unknown' ? 'partial' : 'success',
    summary: typeof data.summary === 'string' ? data.summary : def.title,
    facts,
    data,
  };
  if (action === 'watch.list' && Array.isArray(data.items)) {
    envelope.list_resource = 'watchers';
    envelope.list_rows = data.items.map((w) => ({
      id: w.watch_ref,
      columns: [w.state, w.kind, w.display_name],
      facts: { state: w.state, interval_minutes: w.interval_minutes },
    }));
  } else if (action === 'research.opportunity_matrix' && Array.isArray(data.candidates)) {
    envelope.list_resource = 'candidates';
    envelope.list_rows = data.candidates.map((c) => ({
      id: c.candidate_id,
      columns: [String(c.rank), String(c.weighted_score), c.title],
      facts: { rank: c.rank, weighted_score: c.weighted_score },
    }));
    const first = data.candidates[0];
    if (first) {
      envelope.actions = [{
        name: 'preview',
        command: 'pa venture preview --matrix-ref ' + data.matrix_ref + ' --candidate-id ' + first.candidate_id,
      }];
    }
    envelope.summary = 'Ranked ' + data.candidates.length + ' opportunities in ' + data.matrix_ref + '.';
  } else if (action === 'research.batch_ingest' && Array.isArray(data.items)) {
    envelope.list_resource = 'sources';
    envelope.list_rows = data.items.map((i) => ({
      id: i.source_id,
      columns: [i.status, i.title],
      facts: { status: i.status, kind: i.kind },
    }));
    envelope.actions = [{ name: 'rank', command: 'pa research rank --bundle-ref ' + data.bundle_ref }];
    envelope.summary = 'Collected ' + data.ok_count + ' of ' + data.total_urls + ' sources in ' + data.bundle_ref + '.';
    if (Number(data.blocked_or_failed_count) > 0) envelope.status = 'partial';
  }
  return envelope;
}
