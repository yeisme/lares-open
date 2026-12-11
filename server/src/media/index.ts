import { dispatchVideoDecisionRoutes } from './video-decisions/routes.js';
import { resolveExtensionFlagsFromEnv } from '../extensions/capability-gate.js';
import { randomUUID } from 'node:crypto';
import { which } from 'bun';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import {
  EcosystemDelegatorHub,
  delegationDigest,
  normalizeImageModel,
  normalizeImageQuality,
  resolveImageSize,
  type CommandRunner,
} from '../ecosystem/index.js';
import { commerceHub, type ExecutionLane, type QuoteOperationKind } from '../commerce/index.js';
import type { LaresV4Record } from '../commerce/store.js';
import { mcpClientFor } from '../http/server.js';
import type { McpClientManager, McpClientServerView } from '../runtime/mcp-client.js';

export const MEDIA_JOB_KINDS = ['image', 'video_t2v', 'video_i2v', 'audio_tts', 'audio_sfx', 'audio_stt'] as const;
export type MediaJobKind = (typeof MEDIA_JOB_KINDS)[number];

export const MEDIA_ROUTES = ['eikona', 'aigora_gateway', 'scaena_shot', 'sonora'] as const;
export type MediaRoute = (typeof MEDIA_ROUTES)[number];

export const MEDIA_JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown'] as const;
export type MediaJobStatus = (typeof MEDIA_JOB_STATUSES)[number];

export interface MediaCandidateItem {
  candidate_id: string;
  index: number;
  artifact_ref?: string;
  external_uri?: string;
  adopted: boolean;
}

export interface MediaJobRecord extends LaresV4Record {
  schema: 'assistant.media_job.v1';
  job_ref: string;
  kind: MediaJobKind;
  route: MediaRoute;
  mode: 'single' | 'compare_3';
  lane: ExecutionLane;
  status: MediaJobStatus;
  reconcile_required: boolean;
  unlocked_for_resubmit?: boolean;
  model_ref: string;
  prompt: string;
  size: string;
  aspect_ratio: '1:1' | '16:9' | '9:16';
  quality: 'low' | 'medium' | 'high' | 'auto';
  duration_s?: 5 | 10 | 15;
  resolution?: '720p' | '1080p';
  voice_ref?: string;
  audio_format?: 'mp3' | 'wav';
  reference_uris: string[];
  bot_ref?: string;
  team_ref?: string;
  run_ref?: string;
  scaena_binding?: {
    project_ref: string;
    episode_ref: string;
    shot_ref: string;
    character_anchor_refs: string[];
    sonora_audio_ref?: string;
    scaena_operation_ref: string;
    solocut_bundle_ref: string;
  };
  candidates: MediaCandidateItem[];
  artifact_refs: string[];
  credits_charged: number;
  deduction_plan?: {
    from_daily_refresh: number;
    from_monthly_fast: number;
    from_topup: number;
  } | null;
  refunded?: boolean;
  receipt_ref: string;
  upstream_op_ref?: string;
  transcript?: string;
  error_code?: string;
  error_message?: string;
  created_at: string;
  updated_at: string;
}

export type UpstreamMediaOutcome =
  | { status: 'succeeded'; upstream_op_ref: string; external_uris?: string[]; transcript?: string }
  | { status: 'queued' | 'running'; upstream_op_ref: string }
  | { status: 'unknown'; upstream_op_ref?: string; message?: string }
  | { status: 'failed'; code: string; message: string };

export type ReconcileProbeOutcome =
  | { status: 'settled_succeeded'; upstream_op_ref: string; external_uris?: string[]; transcript?: string }
  | { status: 'confirmed_not_applied' }
  | { status: 'still_running' };

export interface MediaExecutionAdapter {
  submit(job: MediaJobRecord): Promise<UpstreamMediaOutcome>;
  probe(job: MediaJobRecord): Promise<ReconcileProbeOutcome>;
}

function uriPrefixForRoute(route: MediaRoute, kind?: MediaJobKind): string {
  if (route === 'eikona') return 'eikona://artifact';
  if (route === 'scaena_shot') return 'scaena://shot-video';
  if (route === 'sonora') return 'sonora://audio';
  if (kind === 'image') return 'aigora://image';
  if (kind === 'audio_tts' || kind === 'audio_sfx') return 'aigora://audio';
  if (kind === 'audio_stt') return 'aigora://transcript';
  return 'aigora://video';
}

const DEFAULT_ADAPTER: MediaExecutionAdapter = {
  async submit(job) {
    const count = job.mode === 'compare_3' ? 3 : 1;
    const prefix = uriPrefixForRoute(job.route, job.kind);
    return {
      status: 'succeeded',
      upstream_op_ref: `uop_${job.job_ref.slice(5)}`,
      external_uris: Array.from({ length: count }, (_, i) => `${prefix}/${job.job_ref}_${i + 1}`),
      ...(job.kind === 'audio_stt' ? { transcript: `[transcript:${job.job_ref}] ${job.prompt}` } : {}),
    };
  },
  async probe(job) {
    return {
      status: 'settled_succeeded',
      upstream_op_ref: job.upstream_op_ref ?? `uop_${job.job_ref.slice(5)}`,
      external_uris: [`${uriPrefixForRoute(job.route, job.kind)}/${job.job_ref}_recovered`],
    };
  },
};

const SECRET_RE = /(?:sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|AKIA[0-9A-Z]{12,})/i;
const LOCAL_FS_RE = /^(?:\/|~\/|file:\/\/|[A-Za-z]:\\|\.{1,2}\/)/;
const ALLOWED_REF_URI_RE = /^(?:eikona:\/\/artifact\/[A-Za-z0-9_.:-]+|scaena:\/\/[A-Za-z0-9_./:-]+|sonora:\/\/[A-Za-z0-9_./:-]+|aigora:\/\/[A-Za-z0-9_./:-]+|art_[A-Za-z0-9_-]+)$/;
const TRANSIENT_OR_5XX_RE =
  /(?:timeout|timed[_\s-]?out|aborted|HTTP\s*5\d\d|\b50[0234]\b|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed|network|REMOTE_OUTCOME_UNKNOWN)/i;

type YeismeMediaTarget = 'eikona' | 'sonora' | 'scaena';

export interface YeismeLiveMediaAdapterOptions {
  owner?: string;
  mcpClient?: McpClientManager;
  delegator?: EcosystemDelegatorHub;
  hasCli?: (binary: string) => boolean;
  runCommand?: CommandRunner;
}

function targetForRoute(route: MediaRoute): YeismeMediaTarget {
  if (route === 'eikona') return 'eikona';
  if (route === 'sonora') return 'sonora';
  return 'scaena';
}

function isUnifiedServer(server: McpClientServerView): boolean {
  return (
    server.preset_id === 'yeisme-unified-mcp' ||
    server.server_ref === 'yeisme-unified-mcp' ||
    server.server_ref === 'yeisme_unified_mcp'
  );
}

function findConnectedYeismeServer(
  mcpClient: McpClientManager,
  owner: string,
  target: YeismeMediaTarget,
): McpClientServerView | undefined {
  const servers = mcpClient.listServers(owner).filter((s) => s.enabled && s.state === 'connected');
  const direct = servers.find(
    (s) =>
      s.preset_id === target ||
      s.server_ref === target ||
      s.server_ref.startsWith(`${target}-`) ||
      s.server_ref.startsWith(`${target}_`),
  );
  if (direct) return direct;
  return servers.find(isUnifiedServer);
}

function pickMcpSubmitTool(server: McpClientServerView, target: YeismeMediaTarget, kind: MediaJobKind): string {
  const tools = server.tools;
  const isReadOnly = (name: string) =>
    /(?:status|list|get_job|get_task|probe|check|inspect|cancel|delete|doctor|capabilities)/i.test(name);
  const candidates = tools.filter((t) => !isReadOnly(t.name));
  const unified = isUnifiedServer(server);
  const scoped = unified
    ? candidates.filter((t) => t.name.toLowerCase().includes(target))
    : candidates;
  const pool = scoped.length > 0 ? scoped : candidates;

  const pattern =
    target === 'eikona'
      ? /(?:generate|image|create|edit)/i
      : target === 'sonora'
        ? kind === 'audio_sfx'
          ? /(?:sfx|effect|sound|render|audio|generate)/i
          : /(?:tts|speak|voice|synth|render|audio|generate)/i
        : /(?:generate|video|shot|production|render|create)/i;
  const matched = pool.find((t) => pattern.test(t.name));
  if (matched) return matched.name;
  if (pool.length > 0) return pool[0]!.name;
  if (unified) {
    if (target === 'sonora') return kind === 'audio_sfx' ? 'sonora_sfx' : 'sonora_tts';
    return `${target}_generate`;
  }
  if (target === 'sonora') return kind === 'audio_sfx' ? 'sfx' : 'tts';
  return 'generate';
}

function pickMcpProbeTool(server: McpClientServerView, target: YeismeMediaTarget): string {
  const tools = server.tools;
  const unified = isUnifiedServer(server);
  const statusTools = tools.filter((t) =>
    /(?:status|get_job|get_task|job_status|task_status|probe|check|inspect)/i.test(t.name),
  );
  const scoped = unified
    ? statusTools.filter((t) => t.name.toLowerCase().includes(target))
    : statusTools;
  const match = scoped[0] ?? statusTools[0];
  if (match) return match.name;
  return unified ? `${target}_status` : 'status';
}

function tryParseRecord(raw: unknown): Record<string, unknown> | undefined {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function extractOpRef(payload: Record<string, unknown> | undefined, fallback: string): string {
  if (!payload) return fallback;
  for (const key of ['upstream_op_ref', 'operation_ref', 'op_ref', 'run_ref', 'run_id', 'job_id', 'task_id', 'artifact_ref', 'ref']) {
    const val = payload[key];
    if (typeof val === 'string' && val.trim()) return val.trim().slice(0, 160);
  }
  return fallback;
}

function extractExternalUris(payload: Record<string, unknown> | undefined, job: MediaJobRecord, opRef: string): string[] {
  if (payload) {
    for (const arrKey of ['external_uris', 'uris', 'artifact_uris']) {
      const arr = payload[arrKey];
      if (Array.isArray(arr)) {
        const clean = arr.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim());
        if (clean.length > 0) return clean;
      }
    }
    for (const singleKey of ['external_uri', 'artifact_uri', 'uri', 'url', 'artifact_ref']) {
      const val = payload[singleKey];
      if (typeof val === 'string' && val.trim()) {
        const s = val.trim();
        return [s.includes('://') ? s : `${uriPrefixForRoute(job.route)}/${s}`];
      }
    }
  }
  const count = job.mode === 'compare_3' ? 3 : 1;
  const prefix = uriPrefixForRoute(job.route);
  return Array.from({ length: count }, (_, i) => `${prefix}/${opRef}_${i + 1}`);
}

function assertNoLocalPathsForRemote(uris: string[]): void {
  for (const u of uris) {
    if (LOCAL_FS_RE.test(u) || u.includes('/Users/') || u.includes('/var/folders/') || !ALLOWED_REF_URI_RE.test(u)) {
      throw new ControlPlaneApiError(
        400,
        'invalid_reference_uri',
        'Client filesystem paths are forbidden; pass eikona://artifact/<id>, sonora://<ref>, scaena://<ref>, or an owned art_<id> reference.',
        false,
        'upload_artifact_first',
      );
    }
  }
}

export function createYeismeLiveMediaAdapter(
  control: ControlPlane,
  opts: YeismeLiveMediaAdapterOptions = {},
): MediaExecutionAdapter {
  const hasCli = opts.hasCli ?? ((binary: string) => Boolean(which(binary)));
  const delegator =
    opts.delegator ??
    new EcosystemDelegatorHub({
      hasCli,
      ...(opts.runCommand ? { runCommand: opts.runCommand } : {}),
    });

  const resolveMcp = () => opts.mcpClient ?? mcpClientFor(control);

  return {
    async submit(job) {
      assertNoLocalPathsForRemote(job.reference_uris);
      const owner = job.owner_ref || opts.owner || 'owner_local';
      const target = targetForRoute(job.route);
      const mcpClient = resolveMcp();
      const server = findConnectedYeismeServer(mcpClient, owner, target);

      if (server) {
        const toolName = pickMcpSubmitTool(server, target, job.kind);
        const args: Record<string, unknown> = {
          idempotency_key: job.job_ref,
          prompt: job.prompt,
          model_ref: job.model_ref,
          quality: job.quality,
          reference_uris: job.reference_uris,
          ...(job.kind === 'image'
            ? {
                size: job.size,
                aspect_ratio: job.aspect_ratio,
                mode: job.mode,
                count: job.mode === 'compare_3' ? 3 : 1,
              }
            : job.kind === 'audio_tts' || job.kind === 'audio_sfx'
              ? {
                  kind: job.kind,
                  audio_format: job.audio_format ?? 'mp3',
                  ...(job.voice_ref ? { voice_ref: job.voice_ref } : {}),
                }
              : {
                  kind: job.kind,
                  aspect_ratio: job.aspect_ratio,
                  duration_s: job.duration_s ?? 5,
                  resolution: job.resolution ?? '720p',
                  ...(job.scaena_binding ? { scaena_binding: job.scaena_binding } : {}),
                }),
        };

        try {
          const res = await mcpClient.callTool(owner, server.server_ref, toolName, args);
          const payload = tryParseRecord(res.structuredContent) ?? tryParseRecord(res.text);
          const rawErr = res.error ?? (typeof payload?.message === 'string' ? payload.message : res.text);

          if (!res.ok || res.isError) {
            if (payload?.status === 'unknown' || (rawErr && TRANSIENT_OR_5XX_RE.test(rawErr))) {
              return {
                status: 'unknown',
                upstream_op_ref: extractOpRef(payload, job.upstream_op_ref ?? job.job_ref),
                message: rawErr || 'Upstream MCP transport/5xx error; reconcile required.',
              };
            }
            return {
              status: 'failed',
              code: typeof payload?.code === 'string' ? payload.code : 'mcp_tool_error',
              message: rawErr || 'MCP tool returned an error.',
            };
          }

          if (payload?.status === 'unknown') {
            return {
              status: 'unknown',
              upstream_op_ref: extractOpRef(payload, job.upstream_op_ref ?? job.job_ref),
              ...(typeof payload.message === 'string' ? { message: payload.message } : {}),
            };
          }
          if (payload?.status === 'queued' || payload?.status === 'running') {
            return {
              status: payload.status,
              upstream_op_ref: extractOpRef(payload, job.job_ref),
            };
          }
          if (payload?.status === 'failed') {
            return {
              status: 'failed',
              code: typeof payload.code === 'string' ? payload.code : 'upstream_failed',
              message: typeof payload.message === 'string' ? payload.message : 'Upstream reported failure.',
            };
          }

          const opRef = extractOpRef(payload, `uop_${job.job_ref.slice(5)}`);
          return {
            status: 'succeeded',
            upstream_op_ref: opRef,
            external_uris: extractExternalUris(payload, job, opRef),
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            status: 'unknown',
            upstream_op_ref: job.upstream_op_ref ?? job.job_ref,
            message: msg || 'Upstream MCP call threw a transport error; reconcile required.',
          };
        }
      }

      if (!hasCli(target)) {
        return {
          status: 'failed',
          code: 'OWNER_UNAVAILABLE',
          message: `Neither a connected Yeisme MCP server nor local '${target}' CLI is available.`,
        };
      }

      if (target === 'eikona') {
        try {
          const receipt = await delegator.delegateImageGeneration({
            prompt: job.prompt,
            size: job.size,
            aspect_ratio: job.aspect_ratio,
            model_ref: job.model_ref,
            quality: job.quality,
          });
          const rawId = receipt.artifact_ref.replace(/^eikona:/, '');
          return {
            status: 'succeeded',
            upstream_op_ref: receipt.receipt_ref,
            external_uris: [`eikona://artifact/${rawId}`],
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/eikona_unknown/i.test(msg) || TRANSIENT_OR_5XX_RE.test(msg)) {
            return {
              status: 'unknown',
              upstream_op_ref: job.job_ref,
              message: msg,
            };
          }
          if (/eikona_not_installed/i.test(msg)) {
            return { status: 'failed', code: 'OWNER_UNAVAILABLE', message: msg };
          }
          return { status: 'failed', code: 'cli_failed', message: msg };
        }
      }

      if (target === 'sonora') {
        const plan = JSON.stringify({
          idempotency_key: job.job_ref,
          kind: job.kind,
          prompt: job.prompt,
          model_ref: job.model_ref,
          ...(job.voice_ref ? { voice_ref: job.voice_ref } : {}),
          audio_format: job.audio_format ?? 'mp3',
        });
        const argv = ['sonora', 'render', 'start', '--plan', plan, '--json'];
        const res = await delegator.delegateSonora(owner, {
          kind: 'action',
          params: { plan },
          idempotency_key: job.job_ref,
          confirmation: {
            expected_revision: 1,
            payload_digest: delegationDigest('sonora', argv),
            confirmed: true,
          },
        });
        if (res.status === 'unknown') {
          return {
            status: 'unknown',
            upstream_op_ref: res.call_ref ?? job.job_ref,
            message: res.reason ?? 'Sonora CLI timed out; reconcile required.',
          };
        }
        if (res.status === 'unavailable') {
          return { status: 'failed', code: 'OWNER_UNAVAILABLE', message: res.reason ?? 'Sonora CLI unavailable.' };
        }
        if (res.status !== 'succeeded') {
          return { status: 'failed', code: 'cli_failed', message: res.reason ?? 'Sonora CLI execution failed.' };
        }
        const opRef = res.receipt_ref ?? job.job_ref;
        const artUri = res.artifact_ref
          ? res.artifact_ref.includes('://')
            ? res.artifact_ref
            : `sonora://audio/${res.artifact_ref.replace(/^sonora:/, '')}`
          : `sonora://audio/${opRef}`;
        return { status: 'succeeded', upstream_op_ref: opRef, external_uris: [artUri] };
      }

      const project = job.scaena_binding?.project_ref ?? job.job_ref;
      const argv = ['scaena', 'production', 'start', '--project', project, '--json'];
      const res = await delegator.delegateScaena(owner, {
        kind: 'action',
        params: { project },
        idempotency_key: job.job_ref,
        confirmation: {
          expected_revision: 1,
          payload_digest: delegationDigest('scaena', argv),
          confirmed: true,
        },
      });
      if (res.status === 'unknown') {
        return {
          status: 'unknown',
          upstream_op_ref: res.call_ref ?? job.job_ref,
          message: res.reason ?? 'Scaena CLI timed out; reconcile required.',
        };
      }
      if (res.status === 'unavailable') {
        return { status: 'failed', code: 'OWNER_UNAVAILABLE', message: res.reason ?? 'Scaena CLI unavailable.' };
      }
      if (res.status !== 'succeeded') {
        return { status: 'failed', code: 'cli_failed', message: res.reason ?? 'Scaena CLI execution failed.' };
      }
      const opRef = res.receipt_ref ?? job.job_ref;
      const artUri = res.artifact_ref
        ? res.artifact_ref.includes('://')
          ? res.artifact_ref
          : `${uriPrefixForRoute(job.route)}/${res.artifact_ref.replace(/^scaena:/, '')}`
        : `${uriPrefixForRoute(job.route)}/${opRef}`;
      return { status: 'succeeded', upstream_op_ref: opRef, external_uris: [artUri] };
    },

    async probe(job) {
      const owner = job.owner_ref || opts.owner || 'owner_local';
      const target = targetForRoute(job.route);
      const opRef = job.upstream_op_ref ?? job.job_ref;
      const mcpClient = resolveMcp();
      const server = findConnectedYeismeServer(mcpClient, owner, target);

      if (server) {
        const probeTool = pickMcpProbeTool(server, target);
        try {
          const res = await mcpClient.callTool(owner, server.server_ref, probeTool, {
            upstream_op_ref: opRef,
            operation_ref: opRef,
            job_ref: job.job_ref,
          });
          if (!res.ok || res.isError) {
            return { status: 'still_running' };
          }
          const payload = tryParseRecord(res.structuredContent) ?? tryParseRecord(res.text);
          const status = typeof payload?.status === 'string' ? payload.status : '';
          if (status === 'succeeded' || status === 'settled_succeeded' || status === 'completed') {
            return {
              status: 'settled_succeeded',
              upstream_op_ref: extractOpRef(payload, opRef),
              external_uris: extractExternalUris(payload, job, opRef),
            };
          }
          if (status === 'failed' || status === 'cancelled' || status === 'confirmed_not_applied' || status === 'not_found') {
            return { status: 'confirmed_not_applied' };
          }
          return { status: 'still_running' };
        } catch {
          return { status: 'still_running' };
        }
      }

      const cliCall = delegator.callStatus(owner, opRef);
      if (cliCall?.status === 'succeeded') {
        return {
          status: 'settled_succeeded',
          upstream_op_ref: opRef,
          external_uris: [`${uriPrefixForRoute(job.route)}/${opRef}`],
        };
      }
      if (cliCall?.status === 'denied') {
        return { status: 'confirmed_not_applied' };
      }
      return { status: 'still_running' };
    },
  };
}

export interface AigoraOAuthTokenContext {
  owner: string;
  job: MediaJobRecord;
  baseUrl: string;
  operation: 'submit' | 'probe';
}

/** Extension hook for OAuth2/PKCE bearer token resolution on the unified Aigora media gateway. */
export type AigoraOAuthTokenProvider = (
  ctx: AigoraOAuthTokenContext,
) => Promise<{ access_token: string; token_type?: string } | null> | { access_token: string; token_type?: string } | null;

export interface AigoraGatewayOptions {
  baseUrl?: string;
  apiKey?: string;
  oauthTokenProvider?: AigoraOAuthTokenProvider;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function aigoraEndpointPath(kind: MediaJobKind): string {
  switch (kind) {
    case 'image':
      return '/v1/images/generations';
    case 'video_t2v':
    case 'video_i2v':
      return '/v1/videos/generations';
    case 'audio_tts':
    case 'audio_sfx':
      return '/v1/audio/speech';
    case 'audio_stt':
      return '/v1/audio/transcriptions';
  }
}

function buildAigoraPayload(job: MediaJobRecord): Record<string, unknown> {
  const base: Record<string, unknown> = {
    model: job.model_ref,
    idempotency_key: job.job_ref,
    ...(job.reference_uris.length > 0 ? { reference_uris: job.reference_uris } : {}),
  };
  if (job.kind === 'image') {
    return {
      ...base,
      prompt: job.prompt,
      size: job.size,
      aspect_ratio: job.aspect_ratio,
      quality: job.quality,
      n: job.mode === 'compare_3' ? 3 : 1,
    };
  }
  if (job.kind === 'video_t2v' || job.kind === 'video_i2v') {
    return {
      ...base,
      kind: job.kind,
      prompt: job.prompt,
      aspect_ratio: job.aspect_ratio,
      duration_s: job.duration_s ?? 5,
      resolution: job.resolution ?? '720p',
      quality: job.quality,
    };
  }
  if (job.kind === 'audio_tts' || job.kind === 'audio_sfx') {
    return {
      ...base,
      kind: job.kind,
      input: job.prompt,
      prompt: job.prompt,
      voice: job.voice_ref ?? 'alloy',
      response_format: job.audio_format ?? 'mp3',
    };
  }
  // audio_stt
  return {
    ...base,
    kind: 'audio_stt',
    prompt: job.prompt,
    audio_uri: job.reference_uris[0] ?? '',
    response_format: 'json',
  };
}

function extractAigoraUris(payload: Record<string, unknown> | undefined, job: MediaJobRecord, opRef: string): string[] {
  if (payload) {
    if (Array.isArray(payload.data)) {
      const urls = payload.data
        .map((item) => {
          if (!item || typeof item !== 'object') return '';
          const rec = item as Record<string, unknown>;
          for (const k of ['url', 'uri', 'external_uri', 'audio_url', 'video_url']) {
            if (typeof rec[k] === 'string' && rec[k].trim()) return rec[k].trim();
          }
          return '';
        })
        .filter(Boolean);
      if (urls.length > 0) return urls;
    }
    for (const k of ['audio_url', 'video_url', 'image_url']) {
      if (typeof payload[k] === 'string' && payload[k].trim()) return [payload[k].trim()];
    }
  }
  return extractExternalUris(payload, job, opRef);
}

function extractAigoraTranscript(payload: Record<string, unknown> | undefined): string | undefined {
  if (!payload) return undefined;
  for (const key of ['transcript', 'text']) {
    if (typeof payload[key] === 'string' && payload[key].trim()) {
      return payload[key].trim().slice(0, 16_000);
    }
  }
  return undefined;
}

/**
 * Unified Aigora media gateway adapter supporting image, video (t2v/i2v), and audio (TTS/SFX/STT).
 * Supports URL+Key auth and an OAuth bearer token provider extension hook.
 * Fail-closed: network/timeout/5xx/malformed outcomes return `unknown` so callers reconcile rather than blind-retry.
 */
export function createAigoraMediaGatewayAdapter(opts: AigoraGatewayOptions = {}): MediaExecutionAdapter {
  const fetchFn = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 30_000;

  const resolveBaseUrl = (): string => {
    const raw = (opts.baseUrl ?? process.env.AIGORA_BASE_URL ?? process.env.LARES_AIGORA_BASE_URL ?? '').trim();
    return raw.replace(/\/+$/, '');
  };

  const resolveAuthHeader = async (
    job: MediaJobRecord,
    baseUrl: string,
    operation: 'submit' | 'probe',
  ): Promise<string | null> => {
    if (opts.oauthTokenProvider) {
      const oauth = await opts.oauthTokenProvider({
        owner: job.owner_ref || 'owner_local',
        job,
        baseUrl,
        operation,
      });
      if (oauth?.access_token?.trim()) {
        const scheme = oauth.token_type?.trim() || 'Bearer';
        return `${scheme} ${oauth.access_token.trim()}`;
      }
    }
    const key = (opts.apiKey ?? process.env.AIGORA_API_KEY ?? process.env.LARES_AIGORA_API_KEY ?? '').trim();
    if (!key) return null;
    return `Bearer ${key}`;
  };

  return {
    async submit(job) {
      assertNoLocalPathsForRemote(job.reference_uris);
      const baseUrl = resolveBaseUrl();
      if (!baseUrl) {
        return {
          status: 'failed',
          code: 'AIGORA_UNCONFIGURED',
          message: 'Aigora gateway base_url is not configured.',
        };
      }
      const authHeader = await resolveAuthHeader(job, baseUrl, 'submit');
      if (!authHeader) {
        return {
          status: 'failed',
          code: 'AIGORA_UNAUTHORIZED',
          message: 'Aigora gateway requires either an API key or an OAuth token provider.',
        };
      }

      const url = `${baseUrl}${aigoraEndpointPath(job.kind)}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), timeoutMs);
      (timer as { unref?: () => void }).unref?.();

      let res: Response;
      try {
        res = await fetchFn(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: authHeader,
            'idempotency-key': job.job_ref,
          },
          body: JSON.stringify(buildAigoraPayload(job)),
          signal: controller.signal,
        });
      } catch (err) {
        clearTimeout(timer);
        const msg = err instanceof Error ? err.message : String(err);
        return {
          status: 'unknown',
          upstream_op_ref: job.upstream_op_ref ?? job.job_ref,
          message: `Aigora gateway transport/timeout error (${msg}); reconcile required before resubmit.`,
        };
      }
      clearTimeout(timer);

      const rawText = await res.text().catch(() => '');
      const payload = tryParseRecord(rawText);

      if (res.status >= 400 && res.status < 500) {
        const errCode =
          typeof payload?.code === 'string'
            ? payload.code
            : res.status === 401 || res.status === 403
              ? 'aigora_unauthorized'
              : res.status === 429
                ? 'aigora_rate_limited'
                : 'aigora_rejected';
        const errMsg =
          typeof payload?.message === 'string'
            ? payload.message
            : `Aigora gateway rejected request (HTTP ${res.status}).`;
        return { status: 'failed', code: errCode, message: errMsg };
      }

      if (!res.ok) {
        return {
          status: 'unknown',
          upstream_op_ref: extractOpRef(payload, job.upstream_op_ref ?? job.job_ref),
          message: `Aigora gateway returned HTTP ${res.status}; reconcile required without blind retry.`,
        };
      }

      if (!payload) {
        return {
          status: 'unknown',
          upstream_op_ref: job.upstream_op_ref ?? job.job_ref,
          message: 'Aigora gateway returned malformed payload; reconcile required.',
        };
      }

      const status = typeof payload.status === 'string' ? payload.status.toLowerCase() : '';
      if (status === 'unknown') {
        return {
          status: 'unknown',
          upstream_op_ref: extractOpRef(payload, job.upstream_op_ref ?? job.job_ref),
          ...(typeof payload.message === 'string' ? { message: payload.message } : {}),
        };
      }
      if (status === 'queued' || status === 'running' || status === 'pending') {
        return {
          status: status === 'queued' || status === 'pending' ? 'queued' : 'running',
          upstream_op_ref: extractOpRef(payload, job.job_ref),
        };
      }
      if (status === 'failed' || status === 'error') {
        return {
          status: 'failed',
          code: typeof payload.code === 'string' ? payload.code : 'aigora_failed',
          message: typeof payload.message === 'string' ? payload.message : 'Aigora media generation failed.',
        };
      }

      const opRef = extractOpRef(payload, `aigora_op_${job.job_ref.slice(5)}`);
      const transcript = job.kind === 'audio_stt' ? extractAigoraTranscript(payload) : undefined;
      return {
        status: 'succeeded',
        upstream_op_ref: opRef,
        external_uris: extractAigoraUris(payload, job, opRef),
        ...(transcript ? { transcript } : {}),
      };
    },

    async probe(job) {
      const baseUrl = resolveBaseUrl();
      if (!baseUrl) return { status: 'still_running' };
      const authHeader = await resolveAuthHeader(job, baseUrl, 'probe');
      if (!authHeader) return { status: 'still_running' };
      const opRef = job.upstream_op_ref ?? job.job_ref;
      const url = `${baseUrl}/v1/media/operations/${encodeURIComponent(opRef)}`;
      try {
        const res = await fetchFn(url, {
          method: 'GET',
          headers: { authorization: authHeader },
        });
        if (res.status === 404) {
          return { status: 'confirmed_not_applied' };
        }
        if (!res.ok) {
          return { status: 'still_running' };
        }
        const payload = tryParseRecord(await res.text().catch(() => ''));
        const status = typeof payload?.status === 'string' ? payload.status.toLowerCase() : '';
        if (status === 'succeeded' || status === 'settled_succeeded' || status === 'completed') {
          const transcript = job.kind === 'audio_stt' ? extractAigoraTranscript(payload) : undefined;
          return {
            status: 'settled_succeeded',
            upstream_op_ref: extractOpRef(payload, opRef),
            external_uris: extractAigoraUris(payload, job, opRef),
            ...(transcript ? { transcript } : {}),
          };
        }
        if (status === 'failed' || status === 'cancelled' || status === 'confirmed_not_applied' || status === 'not_found') {
          return { status: 'confirmed_not_applied' };
        }
        return { status: 'still_running' };
      } catch {
        return { status: 'still_running' };
      }
    },
  };
}

function rid(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 18)}`;
}

function dimensionsOf(size: string, resolution?: '720p' | '1080p', aspect?: '1:1' | '16:9' | '9:16'): { width: number; height: number } {
  const m = size.match(/^(\d+)x(\d+)$/);
  if (m) return { width: Number(m[1]), height: Number(m[2]) };
  const long = resolution === '1080p' ? 1920 : 1280;
  const short = resolution === '1080p' ? 1080 : 720;
  if (aspect === '16:9') return { width: long, height: short };
  if (aspect === '1:1') return { width: short, height: short };
  return { width: short, height: long };
}

function parseMediaKind(raw: unknown): MediaJobKind {
  if (
    raw === 'image' ||
    raw === 'video_t2v' ||
    raw === 'video_i2v' ||
    raw === 'audio_tts' ||
    raw === 'audio_sfx' ||
    raw === 'audio_stt'
  ) {
    return raw;
  }
  throw new ControlPlaneApiError(400, 'invalid_argument', 'kind must be image, video_t2v, video_i2v, audio_tts, audio_sfx, or audio_stt.');
}

function parseAspectRatio(raw: unknown, kind: MediaJobKind): '1:1' | '16:9' | '9:16' {
  if (raw === '16:9' || raw === '9:16' || raw === '1:1') return raw;
  return kind === 'image' ? '1:1' : '9:16';
}

function quoteOpOf(kind: MediaJobKind, mode: 'single' | 'compare_3'): QuoteOperationKind {
  if (kind === 'audio_stt') return 'audio_tts';
  if (kind !== 'image') return kind;
  return mode === 'compare_3' ? 'image_compare_3' : 'image_single';
}

function parseScaenaBinding(rawBinding: unknown): NonNullable<MediaJobRecord['scaena_binding']> {
  const sb = rawBinding && typeof rawBinding === 'object' ? (rawBinding as Record<string, unknown>) : {};
  const projectRef = typeof sb.project_ref === 'string' ? sb.project_ref.trim() : '';
  const episodeRef = typeof sb.episode_ref === 'string' ? sb.episode_ref.trim() : '';
  const shotRef = typeof sb.shot_ref === 'string' ? sb.shot_ref.trim() : '';
  const anchors = Array.isArray(sb.character_anchor_refs)
    ? sb.character_anchor_refs.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : [];
  if (!projectRef || !episodeRef || !shotRef || anchors.length === 0) {
    throw new ControlPlaneApiError(
      400,
      'invalid_argument',
      'scaena_shot route requires scaena_binding with project_ref, episode_ref, shot_ref, and non-empty character_anchor_refs.',
    );
  }
  const sonoraAudioRef = typeof sb.sonora_audio_ref === 'string' && sb.sonora_audio_ref.trim() ? sb.sonora_audio_ref.trim() : undefined;
  return {
    project_ref: projectRef,
    episode_ref: episodeRef,
    shot_ref: shotRef,
    character_anchor_refs: anchors,
    ...(sonoraAudioRef ? { sonora_audio_ref: sonoraAudioRef } : {}),
    scaena_operation_ref: rid('scaena_op'),
    solocut_bundle_ref: `solocut_bundle:${projectRef}:${episodeRef}`,
  };
}

export function validateReferenceUris(raw: unknown, control: ControlPlane, owner: string): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 8) {
    throw new ControlPlaneApiError(400, 'invalid_reference_uri', 'reference_uris must be an array of at most 8 URIs.');
  }
  return raw.map((item) => {
    if (typeof item !== 'string' || !item.trim()) {
      throw new ControlPlaneApiError(400, 'invalid_reference_uri', 'Each reference URI must be a non-empty string.');
    }
    const u = item.trim();
    if (LOCAL_FS_RE.test(u) || u.includes('/Users/') || u.includes('/var/folders/')) {
      throw new ControlPlaneApiError(
        400,
        'invalid_reference_uri',
        'Client filesystem paths are forbidden; pass eikona://artifact/<id>, sonora://<ref>, scaena://<ref>, or an owned art_<id> reference.',
        false,
        'upload_artifact_first',
      );
    }
    if (!ALLOWED_REF_URI_RE.test(u)) {
      throw new ControlPlaneApiError(400, 'invalid_reference_uri', `Unsupported reference URI format: ${u}`);
    }
    if (u.startsWith('art_')) {
      const art = control.store.artifacts.get(u);
      if (!art || art.owner_ref !== owner) {
        throw new ControlPlaneApiError(404, 'not_found', `Referenced artifact ${u} was not found.`);
      }
    }
    return u;
  });
}

export class MediaGenerationService {
  adapter: MediaExecutionAdapter = DEFAULT_ADAPTER;
  now: () => string = () => new Date().toISOString();
  private liveAdapter?: MediaExecutionAdapter;
  private aigoraConfig?: AigoraGatewayOptions;
  private aigoraAdapter?: MediaExecutionAdapter;

  constructor(private readonly control: ControlPlane) {}

  /** Configure unified Aigora media gateway (URL + API key and/or OAuth token provider hook). */
  configureAigoraGateway(opts: AigoraGatewayOptions | undefined): void {
    this.aigoraConfig = opts ? { ...opts } : undefined;
    this.aigoraAdapter = opts ? createAigoraMediaGatewayAdapter(opts) : undefined;
  }

  /** Register or replace the OAuth token extension hook for Aigora media gateway calls. */
  setAigoraOAuthTokenProvider(provider: AigoraOAuthTokenProvider | undefined): void {
    const next: AigoraGatewayOptions = { ...(this.aigoraConfig ?? {}) };
    if (provider) next.oauthTokenProvider = provider;
    else delete next.oauthTokenProvider;
    this.configureAigoraGateway(next);
  }

  private hub() {
    return commerceHub(this.control);
  }

  private resolveAdapter(owner: string, route: MediaRoute): MediaExecutionAdapter {
    if (this.adapter !== DEFAULT_ADAPTER) {
      return this.adapter;
    }
    if (route === 'aigora_gateway') {
      if (this.aigoraAdapter) return this.aigoraAdapter;
      const envUrl = (process.env.AIGORA_BASE_URL ?? process.env.LARES_AIGORA_BASE_URL ?? '').trim();
      if (envUrl) {
        this.aigoraAdapter = createAigoraMediaGatewayAdapter(this.aigoraConfig ?? {});
        return this.aigoraAdapter;
      }
    }
    const target = targetForRoute(route);
    const hasConnectedMcp = Boolean(findConnectedYeismeServer(mcpClientFor(this.control), owner, target));
    if (hasConnectedMcp || process.env.LARES_MEDIA_LIVE === '1') {
      if (!this.liveAdapter) {
        this.liveAdapter = createYeismeLiveMediaAdapter(this.control);
      }
      return this.liveAdapter;
    }
    return DEFAULT_ADAPTER;
  }

  private emitJobEvent(owner: string, job: MediaJobRecord): void {
    const locked = this.control.store.deviceLocked.get(owner) ?? false;
    const payload: Record<string, unknown> = locked
      ? {
          job_ref: job.job_ref,
          kind: job.kind,
          route: job.route,
          status: job.status,
          reconcile_required: job.reconcile_required,
          redacted_preview: '已保护（锁屏）',
        }
      : {
          job_ref: job.job_ref,
          kind: job.kind,
          route: job.route,
          mode: job.mode,
          status: job.status,
          reconcile_required: job.reconcile_required,
          artifact_refs: job.artifact_refs,
          candidates: job.candidates,
        };
    this.control.store.emit('media.job.updated', job.job_ref, { owner_ref: owner }, payload, job.revision, 'product');
  }

  projectJob(owner: string, job: MediaJobRecord): Record<string, unknown> {
    const locked = this.control.store.deviceLocked.get(owner) ?? false;
    const { owner_ref: _o, ref: _r, deduction_plan: _dp, ...clean } = job;
    if (!locked) return clean;
    return {
      schema: job.schema,
      job_ref: job.job_ref,
      kind: job.kind,
      route: job.route,
      mode: job.mode,
      lane: job.lane,
      status: job.status,
      reconcile_required: job.reconcile_required,
      model_ref: job.model_ref,
      prompt: '',
      redacted_preview: '已保护（锁屏）',
      size: job.size,
      aspect_ratio: job.aspect_ratio,
      quality: job.quality,
      ...(job.duration_s ? { duration_s: job.duration_s } : {}),
      ...(job.resolution ? { resolution: job.resolution } : {}),
      reference_uris: [],
      artifact_refs: [],
      candidates: job.candidates.map((c) => ({ candidate_id: c.candidate_id, index: c.index, adopted: c.adopted })),
      credits_charged: job.credits_charged,
      receipt_ref: job.receipt_ref,
      created_at: job.created_at,
      updated_at: job.updated_at,
    };
  }

  listJobs(owner: string): Array<Record<string, unknown>> {
    return this.hub()
      .store.list<MediaJobRecord>('media_job', owner)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((j) => this.projectJob(owner, j));
  }

  getJob(owner: string, jobRef: string): Record<string, unknown> {
    const job = this.hub().store.get<MediaJobRecord>('media_job', jobRef, owner);
    if (!job) throw new ControlPlaneApiError(404, 'not_found', `Media job ${jobRef} not found.`);
    return this.projectJob(owner, job);
  }

  private materializeArtifacts(owner: string, job: MediaJobRecord, externalUris?: string[]): void {
    if (job.artifact_refs.length > 0) return;
    const count = job.mode === 'compare_3' ? 3 : 1;
    const dims = dimensionsOf(job.size, job.resolution, job.aspect_ratio);
    const createdRefs: string[] = [];
    const candidates: MediaCandidateItem[] = [];

    for (let i = 0; i < count; i++) {
      const isStt = job.kind === 'audio_stt';
      const isAudio = job.kind === 'audio_tts' || job.kind === 'audio_sfx';
      const isVideo = job.kind === 'video_t2v' || job.kind === 'video_i2v';
      const titleSuffix = count > 1 ? ` · 候选 #${i + 1}` : '';
      const artKind = isStt ? 'document' : isAudio ? 'audio' : isVideo ? 'video' : 'image';
      const artTitle = isStt
        ? `语音转写：${job.prompt.slice(0, 32)}${titleSuffix}`
        : isAudio
          ? `${job.kind === 'audio_tts' ? '语音配音' : '音效合成'}：${job.prompt.slice(0, 32)}${titleSuffix}`
          : `${isVideo ? '视频成片' : '视觉候选'}：${job.prompt.slice(0, 32)}${titleSuffix}`;
      const artMime = isStt
        ? 'text/plain'
        : isAudio
          ? job.audio_format === 'wav'
            ? 'audio/wav'
            : 'audio/mpeg'
          : isVideo
            ? 'video/mp4'
            : 'image/png';
      const sttText = isStt ? (job.transcript ?? `[transcript:${job.job_ref}]`) : undefined;
      const art = this.control.artifacts.createArtifact(owner, {
        kind: artKind,
        title: artTitle,
        mime: artMime,
        size_bytes: isStt ? Buffer.byteLength(sttText ?? '', 'utf8') : isAudio ? 64_000 : isVideo ? 512_000 : 128_000,
        sensitivity: 'private',
        ...(job.bot_ref ? { bot_ref: job.bot_ref } : {}),
        ...(job.team_ref ? { team_ref: job.team_ref } : {}),
        ...(job.run_ref ? { run_ref: job.run_ref } : {}),
        preview: {
          ...(isStt
            ? { excerpt: (sttText ?? '').slice(0, 240) }
            : isAudio
              ? { duration_ms: (job.duration_s ?? 5) * 1000 }
              : { width: dims.width, height: dims.height }),
          ...(isVideo ? { duration_ms: (job.duration_s ?? 5) * 1000 } : {}),
          ...(externalUris?.[i] ? { url: externalUris[i] } : {}),
        },
        content: {
          text: isStt
            ? sttText!
            : JSON.stringify({
                job_ref: job.job_ref,
                route: job.route,
                candidate: i + 1,
                model_ref: job.model_ref,
                ...(job.upstream_op_ref ? { upstream_op_ref: job.upstream_op_ref } : {}),
                ...(job.voice_ref ? { voice_ref: job.voice_ref } : {}),
                ...(isAudio ? { audio_format: job.audio_format ?? 'mp3' } : {}),
                uri: externalUris?.[i] ?? '',
              }),
        },
      });
      createdRefs.push(art.artifact_ref);
      candidates.push({
        candidate_id: `cand_${i + 1}`,
        index: i + 1,
        artifact_ref: art.artifact_ref,
        ...(externalUris?.[i] ? { external_uri: externalUris[i] } : {}),
        adopted: count === 1 && i === 0,
      });
    }
    job.artifact_refs = createdRefs;
    job.candidates = candidates;
  }

  private resolveTargetSpec(kind: MediaJobKind, aspect: '1:1' | '16:9' | '9:16', referenceUris: string[], raw: Record<string, unknown>) {
    const rawModelStr = typeof raw.model_ref === 'string' ? raw.model_ref.trim() : '';
    const wantsAigora = raw.route === 'aigora_gateway' || rawModelStr.startsWith('aigora/');

    if (kind === 'image') {
      const route: MediaRoute = wantsAigora ? 'aigora_gateway' : 'eikona';
      const modelRef =
        route === 'aigora_gateway' && rawModelStr
          ? rawModelStr
          : route === 'aigora_gateway'
            ? 'aigora/flux-pro'
            : normalizeImageModel(rawModelStr || undefined);
      if (route === 'aigora_gateway' && (modelRef.includes(':') || !/^[a-z0-9][a-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(modelRef))) {
        throw new ControlPlaneApiError(400, 'invalid_model_ref', 'Image model_ref must use provider/model slash form.');
      }
      return {
        route,
        modelRef,
        size: resolveImageSize({
          size: typeof raw.size === 'string' ? raw.size : undefined,
          aspect_ratio: aspect,
        }),
        durationS: undefined,
        resolution: undefined,
        voiceRef: undefined,
        audioFormat: undefined,
        scaenaBinding: undefined,
      };
    }

    if (kind === 'audio_tts' || kind === 'audio_sfx' || kind === 'audio_stt') {
      const route: MediaRoute =
        kind === 'audio_stt'
          ? raw.route === 'sonora'
            ? 'sonora'
            : 'aigora_gateway'
          : wantsAigora
            ? 'aigora_gateway'
            : 'sonora';
      const defaultAudioModel =
        kind === 'audio_stt'
          ? 'aigora/whisper-large-v3'
          : route === 'aigora_gateway'
            ? kind === 'audio_tts'
              ? 'aigora/tts-1'
              : 'aigora/sfx-1'
            : kind === 'audio_tts'
              ? 'sonora/tts-v1'
              : 'sonora/sfx-v1';
      const rawAudioModel = rawModelStr || defaultAudioModel;
      if (rawAudioModel.includes(':') || !/^[a-z0-9][a-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(rawAudioModel)) {
        throw new ControlPlaneApiError(400, 'invalid_model_ref', 'Audio model_ref must use provider/model slash form.');
      }
      const voiceRef = typeof raw.voice_ref === 'string' && raw.voice_ref.trim() ? raw.voice_ref.trim().slice(0, 120) : undefined;
      const audioFormat: 'mp3' | 'wav' = raw.audio_format === 'wav' ? 'wav' : 'mp3';
      return {
        route,
        modelRef: rawAudioModel,
        size: 'audio',
        durationS: undefined,
        resolution: undefined,
        voiceRef,
        audioFormat,
        scaenaBinding: undefined,
      };
    }

    if (kind === 'video_i2v' && referenceUris.length === 0) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'video_i2v requires at least one reference_uris anchor (first frame or character sheet).');
    }
    const route: MediaRoute = raw.route === 'scaena_shot' ? 'scaena_shot' : 'aigora_gateway';
    const durationS: 5 | 10 | 15 = raw.duration_s === 10 || raw.duration_s === 15 ? raw.duration_s : 5;
    const resolution: '720p' | '1080p' = raw.resolution === '1080p' ? '1080p' : '720p';
    const dims = dimensionsOf('', resolution, aspect);
    const rawVideoModel = typeof raw.model_ref === 'string' && raw.model_ref.trim() ? raw.model_ref.trim() : 'aigora/seedance-2.5-flash';
    if (rawVideoModel.includes(':') || !/^[a-z0-9][a-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(rawVideoModel)) {
      throw new ControlPlaneApiError(400, 'invalid_model_ref', 'Video model_ref must use provider/model slash form.');
    }
    const scaenaBinding = route === 'scaena_shot' ? parseScaenaBinding(raw.scaena_binding) : undefined;
    return {
      route,
      modelRef: rawVideoModel,
      size: `${dims.width}x${dims.height}`,
      durationS,
      resolution,
      voiceRef: undefined,
      audioFormat: undefined,
      scaenaBinding,
    };
  }

  async submitJob(owner: string, idempotencyKey: string | undefined, raw: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { store, commerce } = this.hub();
    await store.ensureMediaJobs();
    if (this.control.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before starting media generation.', false, 'unlock_device');
    }
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Media generation requires an Idempotency-Key.');
    }

    const scope = `${owner}:media_job:${idempotencyKey}`;
    const digest = JSON.stringify(raw);
    const idemCheck = store.checkIdempotency<string>(scope, digest);
    if (idemCheck.hit) {
      if (idemCheck.conflict) {
        throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different media job payload.');
      }
      const existing = store.get<MediaJobRecord>('media_job', idemCheck.result!, owner)!;
      return { replayed: true, job: this.projectJob(owner, existing) };
    }

    const kind = parseMediaKind(raw.kind);
    const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
    if (!prompt || prompt.length > 4000) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'prompt is required (1..4000 chars).');
    }
    if (SECRET_RE.test(prompt)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Prompt contains secret-like credentials; request rejected.');
    }

    const aspect = parseAspectRatio(raw.aspect_ratio, kind);
    const lane: ExecutionLane = raw.lane === 'off_peak' ? 'off_peak' : 'fast';
    const referenceUris = validateReferenceUris(raw.reference_uris, this.control, owner);

    const quality = normalizeImageQuality(typeof raw.quality === 'string' ? raw.quality : 'high');
    const mode: 'single' | 'compare_3' = kind === 'image' && raw.mode === 'compare_3' ? 'compare_3' : 'single';
    const spec = this.resolveTargetSpec(kind, aspect, referenceUris, raw);

    const unknownBlocking = store.list<MediaJobRecord>('media_job', owner, (j) => {
      if (j.status !== 'unknown' || j.unlocked_for_resubmit) return false;
      if (j.kind === kind && j.prompt === prompt) return true;
      if (
        spec.scaenaBinding &&
        j.scaena_binding &&
        j.scaena_binding.project_ref === spec.scaenaBinding.project_ref &&
        j.scaena_binding.episode_ref === spec.scaenaBinding.episode_ref &&
        j.scaena_binding.shot_ref === spec.scaenaBinding.shot_ref
      ) {
        return true;
      }
      return false;
    });
    if (unknownBlocking.length > 0) {
      throw new ControlPlaneApiError(
        409,
        'reconcile_required',
        `Prior media job ${unknownBlocking[0]!.job_ref} is in unknown state; reconcile it before re-submitting.`,
        false,
        'reconcile_media_job',
      );
    }

    const charged = commerce.charge(owner, {
      operation: quoteOpOf(kind, mode),
      lane,
      quality,
      ...(spec.durationS ? { duration_s: spec.durationS } : {}),
      ...(spec.resolution ? { resolution: spec.resolution } : {}),
      confirmed: raw.confirmed === true,
    });

    const jobRef = rid('mjob');
    const createdAt = this.now();
    const job: MediaJobRecord = {
      ref: jobRef,
      owner_ref: owner,
      revision: 1,
      schema: 'assistant.media_job.v1',
      job_ref: jobRef,
      kind,
      route: spec.route,
      mode,
      lane,
      status: 'running',
      reconcile_required: false,
      model_ref: spec.modelRef,
      prompt,
      size: spec.size,
      aspect_ratio: aspect,
      quality,
      ...(spec.durationS ? { duration_s: spec.durationS } : {}),
      ...(spec.resolution ? { resolution: spec.resolution } : {}),
      ...(spec.voiceRef ? { voice_ref: spec.voiceRef } : {}),
      ...(spec.audioFormat ? { audio_format: spec.audioFormat } : {}),
      reference_uris: referenceUris,
      ...(typeof raw.bot_ref === 'string' ? { bot_ref: raw.bot_ref } : {}),
      ...(typeof raw.team_ref === 'string' ? { team_ref: raw.team_ref } : {}),
      ...(typeof raw.run_ref === 'string' ? { run_ref: raw.run_ref } : {}),
      ...(spec.scaenaBinding ? { scaena_binding: spec.scaenaBinding } : {}),
      candidates: [],
      artifact_refs: [],
      credits_charged: charged.quote.effective_credits,
      deduction_plan: charged.quote.deduction_plan,
      refunded: false,
      receipt_ref: rid('rcpt_media'),
      created_at: createdAt,
      updated_at: createdAt,
    };

    store.put('media_job', job);
    let outcome: UpstreamMediaOutcome;
    try {
      outcome = await this.resolveAdapter(owner, job.route).submit(job);
    } catch (err) {
      commerce.refund(owner, job.deduction_plan);
      job.credits_charged = 0;
      job.refunded = true;
      job.status = 'failed';
      job.error_code = 'adapter_error';
      job.error_message = 'Upstream media adapter threw an error; reserved credits refunded.';
      job.revision += 1;
      job.updated_at = this.now();
      store.put('media_job', job);
      await store.settle();
      throw err;
    }
    this.applySubmitOutcome(owner, job, outcome);
    if (job.status === 'failed' && !job.refunded) {
      commerce.refund(owner, job.deduction_plan);
      job.credits_charged = 0;
      job.refunded = true;
    }

    job.revision += 1;
    job.updated_at = this.now();
    store.put('media_job', job);
    store.saveIdempotency(scope, digest, jobRef);
    await store.settle();
    this.emitJobEvent(owner, job);

    return { replayed: false, job: this.projectJob(owner, job), quote: charged.quote };
  }

  private applySubmitOutcome(owner: string, job: MediaJobRecord, outcome: UpstreamMediaOutcome): void {
    if (outcome.status === 'succeeded') {
      job.status = 'succeeded';
      job.upstream_op_ref = outcome.upstream_op_ref;
      if (outcome.transcript) job.transcript = outcome.transcript;
      this.materializeArtifacts(owner, job, outcome.external_uris);
      return;
    }
    if (outcome.status === 'unknown') {
      job.status = 'unknown';
      job.reconcile_required = true;
      if (outcome.upstream_op_ref) job.upstream_op_ref = outcome.upstream_op_ref;
      job.error_message = outcome.message ?? 'Upstream execution outcome is unknown; single-step reconcile required.';
      return;
    }
    if (outcome.status === 'failed') {
      job.status = 'failed';
      job.error_code = outcome.code;
      job.error_message = outcome.message;
      return;
    }
    job.status = outcome.status;
    job.upstream_op_ref = outcome.upstream_op_ref;
  }

  async reconcileJob(owner: string, jobRef: string): Promise<Record<string, unknown>> {
    const { store } = this.hub();
    await store.ensureMediaJobs();
    if (this.control.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before reconciling media job.');
    }
    const job = store.get<MediaJobRecord>('media_job', jobRef, owner);
    if (!job) throw new ControlPlaneApiError(404, 'not_found', `Media job ${jobRef} not found.`);
    if (job.status !== 'unknown' && !job.reconcile_required) {
      return { reconciled: false, resolution: 'already_settled', job: this.projectJob(owner, job) };
    }

    const expectedRev = job.revision;
    const probe = await this.resolveAdapter(owner, job.route).probe(job);
    const latest = store.get<MediaJobRecord>('media_job', jobRef, owner);
    if (!latest || latest.revision !== expectedRev) {
      throw new ControlPlaneApiError(409, 'revision_conflict', `Media job ${jobRef} was concurrently reconciled.`);
    }

    let resolution: 'settled_succeeded' | 'confirmed_not_applied' | 'still_running';
    let shouldRefund = false;
    if (probe.status === 'settled_succeeded') {
      job.status = 'succeeded';
      job.reconcile_required = false;
      job.upstream_op_ref = probe.upstream_op_ref;
      if (probe.transcript) job.transcript = probe.transcript;
      delete job.error_message;
      this.materializeArtifacts(owner, job, probe.external_uris);
      resolution = 'settled_succeeded';
    } else if (probe.status === 'confirmed_not_applied') {
      shouldRefund = !job.refunded;
      job.credits_charged = 0;
      job.refunded = true;
      job.status = 'cancelled';
      job.reconcile_required = false;
      job.unlocked_for_resubmit = true;
      job.error_message = 'Reconcile confirmed upstream did not apply the job; credits refunded and safe to resubmit.';
      resolution = 'confirmed_not_applied';
    } else {
      job.status = 'unknown';
      job.reconcile_required = true;
      resolution = 'still_running';
    }
    job.revision = expectedRev + 1;
    job.updated_at = this.now();
    store.putIfRevision('media_job', job, expectedRev);
    if (shouldRefund) {
      this.hub().commerce.refund(owner, job.deduction_plan);
    }
    await store.settle();
    this.emitJobEvent(owner, job);
    return { reconciled: true, resolution, job: this.projectJob(owner, job) };
  }

  async adoptCandidate(owner: string, jobRef: string, candidateId: string): Promise<Record<string, unknown>> {
    const { store } = this.hub();
    await store.ensureMediaJobs();
    if (this.control.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked.');
    }
    const job = store.get<MediaJobRecord>('media_job', jobRef, owner);
    if (!job) throw new ControlPlaneApiError(404, 'not_found', `Media job ${jobRef} not found.`);
    if (!job.candidates.some((c) => c.candidate_id === candidateId)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Candidate ${candidateId} not found in job ${jobRef}.`);
    }
    job.candidates = job.candidates.map((c) => ({ ...c, adopted: c.candidate_id === candidateId }));
    job.revision += 1;
    job.updated_at = this.now();
    store.put('media_job', job);
    await store.settle();
    this.emitJobEvent(owner, job);
    const winner = job.candidates.find((c) => c.adopted)!;
    return { adopted_candidate: winner, job: this.projectJob(owner, job) };
  }
}

const mediaServices = new WeakMap<ControlPlane, MediaGenerationService>();

export function mediaServiceFor(control: ControlPlane): MediaGenerationService {
  let s = mediaServices.get(control);
  if (!s) {
    s = new MediaGenerationService(control);
    mediaServices.set(control, s);
  }
  return s;
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, x-user-ref, idempotency-key, if-match, if-none-match',
};
const jsonCors = (data: unknown, status = 200) => Response.json(data, { status, headers: CORS });

export async function dispatchMediaRoutes(
  request: Request,
  url: URL,
  owner: string,
  control: ControlPlane,
): Promise<Response | null | undefined> {
  if (!url.pathname.startsWith('/v1/media/')) return undefined;
  const video = await dispatchVideoDecisionRoutes(request, url, owner, control);
  if (video) return video;
  if (!resolveExtensionFlagsFromEnv().vertical_media) return null;
  const method = request.method.toUpperCase();
  if (method !== 'GET' && control.store.killSwitches.writer) {
    throw new ControlPlaneApiError(503, 'writer_unavailable', 'Writer kill-switch is active.');
  }
  const idem = request.headers.get('idempotency-key') ?? undefined;
  const svc = mediaServiceFor(control);
  const body = async (): Promise<Record<string, unknown>> => {
    const v = await request.json().catch(() => ({}));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  };

  if (url.pathname === '/v1/media/jobs' && method === 'GET') {
    return jsonCors({ schema: 'assistant.media_job_list.v1', jobs: svc.listJobs(owner) });
  }
  if (url.pathname === '/v1/media/jobs' && method === 'POST') {
    const b = await body();
    const fallbackKey = typeof b.idempotency_key === 'string' ? b.idempotency_key : undefined;
    const out = await svc.submitJob(owner, idem ?? fallbackKey, b);
    return jsonCors(out, out.replayed ? 200 : 201);
  }

  const getMatch = url.pathname.match(/^\/v1\/media\/jobs\/([^/]+)$/);
  if (getMatch && method === 'GET') {
    return jsonCors({ job: svc.getJob(owner, decodeURIComponent(getMatch[1]!)) });
  }
  const recMatch = url.pathname.match(/^\/v1\/media\/jobs\/([^/]+)\/reconcile$/);
  if (recMatch && method === 'POST') {
    return jsonCors(await svc.reconcileJob(owner, decodeURIComponent(recMatch[1]!)));
  }
  const adoptMatch = url.pathname.match(/^\/v1\/media\/jobs\/([^/]+)\/adopt$/);
  if (adoptMatch && method === 'POST') {
    const b = await body();
    const candidateId = typeof b.candidate_id === 'string' ? b.candidate_id : '';
    return jsonCors(await svc.adoptCandidate(owner, decodeURIComponent(adoptMatch[1]!), candidateId));
  }
  return undefined;
}
