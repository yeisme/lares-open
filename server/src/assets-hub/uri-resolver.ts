import type { ControlPlane } from '../core.js';
import type { StoredArtifact } from '../artifacts.js';
import { ControlPlaneApiError } from '../errors.js';
import { stripSecretText } from '../import/secrets.js';
import type { AssetRegistry } from './registry.js';
import {
  ALL_SENSITIVE_PATH_DENYLIST,
  isSensitivePathDenied,
  opaqueGrantTokenSchema,
  type AssetDomain,
  type AssetRecord,
} from '../../../packages/contracts/src/assets-hub.js';
import {
  ASSET_REF_RE,
  FORBIDDEN_HOST_PATH_KEYS,
  LARES_ASSET_RESOLVE_MAX_BATCH,
  LARES_ASSET_URI_PREFIX,
  LARES_ASSET_URI_SCHEMA,
  SPATIAL_ARTIFACT_KINDS,
  containsHostAbsolutePath,
  extractLaresAssetUris,
  formatLaresAssetMarkdownLink,
  formatLaresAssetUri,
  hasForbiddenHostPathDeep,
  normalizeArtifactThumbPath,
  normalizeDominantHsl,
  parseLaresAssetUri,
  type AssetResolveResponse,
  type ParsedLaresAssetUri,
  type ResolvedAssetView,
  type SpatialArtifactKind,
} from '../../../packages/contracts/src/asset-uri.js';

export const DEFAULT_ASSET_READ_MAX_BYTES = 65_536;
export const MAX_ASSET_READ_MAX_BYTES = 262_144;
const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 100;

const BARE_OPAQUE_REF_RE = ASSET_REF_RE;
const EMBEDDED_HOST_PATH_SCRUB_RE =
  /(^|[\s"'([=:,])(?:\/(?:Users|home|root|etc|var|tmp|opt|srv|mnt|media|private|Volumes|Library|Applications|System|proc|sys|dev)\/[^\s"'`)\],;]+|~\/[^\s"'`)\],;]+|[A-Za-z]:[\\/][^\s"'`)\],;]+|\\\\[A-Za-z0-9._-]+\\[^\s"'`)\],;]+|file:\/\/[^\s"'`)\],;]+)/gi;
const LEADING_UNIX_PATH_SCRUB_RE = /^\/(?!\/)[^\s/]+\/[^\s]*/;

const TEXT_ARTIFACT_KINDS = new Set([
  'document',
  'markdown',
  'code',
  'table',
  'web_link',
  'html',
  'react',
  'mermaid',
  'svg',
  'diff',
]);

export interface ReadAssetContentOptions {
  maxBytes?: number;
  offset?: number;
  encoding?: 'utf-8' | 'base64';
}

export interface ReadAssetContentResult {
  uri: string;
  ref: string;
  kind: string;
  mime: string;
  size_bytes: number;
  truncated: boolean;
  encoding: 'utf-8' | 'base64';
  content: string;
  redacted: boolean;
}

export interface AssetSearchQuery {
  q?: string;
  kind?: string;
  tag?: string;
  collection?: string;
  domain?: AssetDomain;
  limit?: number;
}

export interface MintedAssetLinkItem {
  ref: string;
  uri: string;
  markdown: string;
  title: string;
}

export interface PromptGroundingResult {
  uris: string[];
  artifact_refs: string[];
  resolved: ResolvedAssetView[];
  grounding_text: string | null;
}

type AssetRegistryProvider = (control: ControlPlane) => AssetRegistry | undefined;

let globalRegistryProvider: AssetRegistryProvider | undefined;
const attachedRegistries = new WeakMap<ControlPlane, AssetRegistry>();
const resolverCache = new WeakMap<ControlPlane, AgentAssetResolver>();

/**
 * Registers the control-plane AssetRegistry lookup hook (called by `http/server.ts`)
 * without creating a static circular import.
 */
export function setAssetHubRegistryResolver(provider: AssetRegistryProvider): void {
  globalRegistryProvider = provider;
}

/** Explicitly binds an `AssetRegistry` to a `ControlPlane` instance for URI resolution. */
export function attachAssetRegistry(control: ControlPlane, registry: AssetRegistry): void {
  attachedRegistries.set(control, registry);
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function stripControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? ' ' : value[i];
  }
  return out;
}

function safeInvalidDisplayUri(raw: unknown): string {
  if (typeof raw !== 'string') return '[redacted_invalid_uri]';
  const trimmed = raw.trim();
  if (
    !trimmed ||
    hasControlChar(trimmed) ||
    containsHostAbsolutePath(trimmed, true) ||
    isSensitivePathDenied(trimmed, ALL_SENSITIVE_PATH_DENYLIST)
  ) {
    return '[redacted_invalid_uri]';
  }
  return trimmed.slice(0, 256);
}

function sanitizeDisplayText(raw: string | undefined, fallback: string | undefined, maxLen = 200): string | undefined {
  if (typeof raw !== 'string') return fallback;
  const cleaned = stripSecretText(stripControlChars(raw)).text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  if (containsHostAbsolutePath(cleaned, true) || isSensitivePathDenied(cleaned, ALL_SENSITIVE_PATH_DENYLIST)) {
    return fallback;
  }
  return cleaned.slice(0, maxLen);
}

function sanitizeBodyText(raw: string | undefined, maxLen = 1000): { text: string | undefined; redacted: boolean } {
  if (typeof raw !== 'string') return { text: undefined, redacted: false };
  const secretRes = stripSecretText(raw);
  let text = secretRes.text;
  let redacted = secretRes.dropped > 0;

  const afterEmbedded = text.replace(EMBEDDED_HOST_PATH_SCRUB_RE, (_m, prefix: string) => {
    redacted = true;
    return `${prefix}[redacted_path]`;
  });
  text = afterEmbedded;
  if (LEADING_UNIX_PATH_SCRUB_RE.test(text.trim())) {
    text = text.trim().replace(LEADING_UNIX_PATH_SCRUB_RE, '[redacted_path]');
    redacted = true;
  }
  if (containsHostAbsolutePath(text, false)) {
    return { text: '[redacted]', redacted: true };
  }
  const clipped = text.slice(0, maxLen);
  return { text: clipped || undefined, redacted };
}

function sanitizeObjectForAgentJson(value: unknown, depth = 0): { clean: unknown; redacted: boolean } {
  if (depth > 6) return { clean: undefined, redacted: false };
  if (typeof value === 'string') {
    const res = sanitizeBodyText(value, 4096);
    return { clean: res.text ?? '', redacted: res.redacted };
  }
  if (Array.isArray(value)) {
    let redacted = false;
    const items = value.slice(0, 200).map((item) => {
      const r = sanitizeObjectForAgentJson(item, depth + 1);
      if (r.redacted) redacted = true;
      return r.clean;
    });
    return { clean: items, redacted };
  }
  if (value && typeof value === 'object') {
    let redacted = false;
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if ((FORBIDDEN_HOST_PATH_KEYS as readonly string[]).includes(key)) {
        redacted = true;
        continue;
      }
      const r = sanitizeObjectForAgentJson(val, depth + 1);
      if (r.redacted) redacted = true;
      if (r.clean !== undefined) out[key] = r.clean;
    }
    return { clean: out, redacted };
  }
  return { clean: value, redacted: false };
}

function metadataContainsSensitivePath(value: unknown, depth = 0): boolean {
  if (depth > 4 || value === null || value === undefined) return false;
  if (typeof value === 'string') {
    return isSensitivePathDenied(value, ALL_SENSITIVE_PATH_DENYLIST);
  }
  if (Array.isArray(value)) {
    return value.some((item) => metadataContainsSensitivePath(item, depth + 1));
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if ((FORBIDDEN_HOST_PATH_KEYS as readonly string[]).includes(k) && typeof v === 'string') {
        if (isSensitivePathDenied(v, ALL_SENSITIVE_PATH_DENYLIST)) return true;
      }
      if (metadataContainsSensitivePath(v, depth + 1)) return true;
    }
  }
  return false;
}

export function isAssetRecordSensitive(record: AssetRecord): boolean {
  if (isSensitivePathDenied(record.external_key, ALL_SENSITIVE_PATH_DENYLIST)) return true;
  if (isSensitivePathDenied(record.display_name, ALL_SENSITIVE_PATH_DENYLIST)) return true;
  if (record.opaque_ref !== undefined) {
    if (!opaqueGrantTokenSchema.safeParse(record.opaque_ref).success) return true;
    if (isSensitivePathDenied(record.opaque_ref, ALL_SENSITIVE_PATH_DENYLIST)) return true;
  }
  if (record.domain === 'file_workspace' && record.summary && isSensitivePathDenied(record.summary, ALL_SENSITIVE_PATH_DENYLIST)) {
    return true;
  }
  if (record.metadata && metadataContainsSensitivePath(record.metadata)) return true;
  return false;
}

export function isArtifactSensitive(artifact: StoredArtifact): boolean {
  if (isSensitivePathDenied(artifact.title, ALL_SENSITIVE_PATH_DENYLIST)) return true;
  if (artifact.collection && isSensitivePathDenied(artifact.collection, ALL_SENSITIVE_PATH_DENYLIST)) return true;
  if (artifact.content && 'fixture' in artifact.content && isSensitivePathDenied(artifact.content.fixture, ALL_SENSITIVE_PATH_DENYLIST)) {
    return true;
  }
  return false;
}

function toSpatialArtifactKind(kind: string): SpatialArtifactKind {
  return (SPATIAL_ARTIFACT_KINDS as readonly string[]).includes(kind)
    ? (kind as SpatialArtifactKind)
    : 'unsupported';
}

function isTextMimeOrKind(kind: string, mime: string): boolean {
  if (TEXT_ARTIFACT_KINDS.has(kind)) return true;
  const lower = mime.split(';')[0]?.trim().toLowerCase() ?? '';
  return (
    lower.startsWith('text/') ||
    lower === 'application/json' ||
    lower === 'application/xml' ||
    lower === 'application/javascript' ||
    lower === 'application/typescript' ||
    lower === 'application/x-yaml' ||
    lower === 'image/svg+xml'
  );
}

function isThumbCapableArtifact(artifact: StoredArtifact): boolean {
  return (
    artifact.kind === 'image' ||
    artifact.mime.startsWith('image/') ||
    Boolean(artifact.preview.poster_ref) ||
    Boolean(artifact.preview.thumb_path)
  );
}

function parseOrNormalizeUri(uriOrRef: string): ReturnType<typeof parseLaresAssetUri> {
  if (typeof uriOrRef !== 'string') {
    return parseLaresAssetUri(uriOrRef);
  }
  if (BARE_OPAQUE_REF_RE.test(uriOrRef)) {
    return parseLaresAssetUri(`${LARES_ASSET_URI_PREFIX}${uriOrRef}`);
  }
  return parseLaresAssetUri(uriOrRef);
}

function assertNoHostPathInView(view: ResolvedAssetView): ResolvedAssetView {
  if (hasForbiddenHostPathDeep(view)) {
    throw new ControlPlaneApiError(
      500,
      'host_path_redaction_failed',
      'Refused to return resolved asset view containing a host absolute path.',
    );
  }
  return view;
}

/**
 * Single authoritative security boundary for resolving, reading, searching, minting,
 * and prompt-grounding opaque `lares://asset/<ref>` links across HTTP, Bots/Teams, MCP, and CLI.
 */
export class AgentAssetResolver {
  constructor(
    private readonly control: ControlPlane,
    private readonly explicitRegistry?: AssetRegistry,
  ) {}

  getRegistry(): AssetRegistry | undefined {
    if (this.explicitRegistry) return this.explicitRegistry;
    const attached = attachedRegistries.get(this.control);
    if (attached) return attached;
    const duck = this.control as unknown as {
      assetsHub?: { registry?: AssetRegistry };
      assetRegistry?: AssetRegistry;
    };
    if (duck.assetsHub?.registry) return duck.assetsHub.registry;
    if (duck.assetRegistry) return duck.assetRegistry;
    return globalRegistryProvider?.(this.control);
  }

  private resolveArtifactView(artifact: StoredArtifact, parsed: ParsedLaresAssetUri, locked: boolean): ResolvedAssetView {
    if (locked && artifact.sensitivity === 'private') {
      return assertNoHostPathInView({
        schema: LARES_ASSET_URI_SCHEMA,
        uri: parsed.uri,
        status: 'locked',
        kind: 'artifact',
        ref: artifact.artifact_ref,
        ...(parsed.anchor ? { anchor: parsed.anchor } : {}),
        artifact_kind: toSpatialArtifactKind(artifact.kind),
        sensitivity: artifact.sensitivity,
        redacted_preview: '受保护资产（锁屏已遮蔽）',
        error_code: 'device_locked',
        reason: 'Device is locked; unlock before accessing private asset.',
      });
    }

    if (isArtifactSensitive(artifact)) {
      return assertNoHostPathInView({
        schema: LARES_ASSET_URI_SCHEMA,
        uri: parsed.uri,
        status: 'sensitive_blocked',
        kind: 'artifact',
        ref: artifact.artifact_ref,
        ...(parsed.anchor ? { anchor: parsed.anchor } : {}),
        error_code: 'sensitive_path_blocked',
        reason: 'Asset matches sensitive path denylist.',
      });
    }

    const projected = this.control.artifacts.project(artifact, false);
    const title = sanitizeDisplayText(projected.title, projected.artifact_ref, 200) ?? projected.artifact_ref;
    const excerpt = sanitizeBodyText(projected.preview.excerpt, 2000).text;
    const tags = projected.tags
      ?.map((tag) => sanitizeDisplayText(tag, undefined, 64))
      .filter((tag): tag is string => Boolean(tag))
      .slice(0, 16);
    const collection = sanitizeDisplayText(projected.collection, undefined, 120);
    const dominantHsl = normalizeDominantHsl(projected.preview.dominant_hsl);
    const candidateThumb =
      projected.preview.thumb_path ??
      (isThumbCapableArtifact(artifact) ? `/v1/artifacts/${encodeURIComponent(projected.artifact_ref)}/thumb` : undefined);
    const thumbPath = normalizeArtifactThumbPath(candidateThumb);

    return assertNoHostPathInView({
      schema: LARES_ASSET_URI_SCHEMA,
      uri: parsed.uri,
      status: 'resolved',
      kind: 'artifact',
      ref: projected.artifact_ref,
      ...(parsed.anchor ? { anchor: parsed.anchor } : {}),
      title,
      ...(excerpt ? { excerpt } : {}),
      artifact_kind: toSpatialArtifactKind(projected.kind),
      mime: projected.mime,
      size_bytes: projected.size_bytes,
      ...(typeof projected.preview.width === 'number' && projected.preview.width > 0
        ? { width: Math.round(projected.preview.width) }
        : {}),
      ...(typeof projected.preview.height === 'number' && projected.preview.height > 0
        ? { height: Math.round(projected.preview.height) }
        : {}),
      ...(typeof projected.preview.duration_ms === 'number' && projected.preview.duration_ms >= 0
        ? { duration_ms: projected.preview.duration_ms }
        : {}),
      ...(dominantHsl ? { dominant_hsl: dominantHsl } : {}),
      sensitivity: projected.sensitivity,
      ...(tags && tags.length > 0 ? { tags } : {}),
      ...(collection ? { collection } : {}),
      ...(thumbPath ? { thumb_path: thumbPath } : {}),
      content_path: projected.content_path,
      created_at: projected.created_at,
    });
  }

  private resolveAssetRecordView(record: AssetRecord, parsed: ParsedLaresAssetUri, locked: boolean): ResolvedAssetView {
    if (locked && record.domain === 'file_workspace') {
      return assertNoHostPathInView({
        schema: LARES_ASSET_URI_SCHEMA,
        uri: parsed.uri,
        status: 'locked',
        kind: 'asset_record',
        ref: record.asset_ref,
        ...(parsed.anchor ? { anchor: parsed.anchor } : {}),
        domain: record.domain,
        sensitivity: 'private',
        redacted_preview: '受保护工作区资产（锁屏已遮蔽）',
        error_code: 'device_locked',
        reason: 'Device is locked; unlock before accessing workspace asset.',
      });
    }

    if (isAssetRecordSensitive(record)) {
      return assertNoHostPathInView({
        schema: LARES_ASSET_URI_SCHEMA,
        uri: parsed.uri,
        status: 'sensitive_blocked',
        kind: 'asset_record',
        ref: record.asset_ref,
        ...(parsed.anchor ? { anchor: parsed.anchor } : {}),
        domain: record.domain,
        error_code: 'sensitive_path_blocked',
        reason: 'Asset matches sensitive path denylist.',
      });
    }

    const title = sanitizeDisplayText(record.display_name, record.asset_ref, 200) ?? record.asset_ref;
    const summary = sanitizeBodyText(record.summary, 1000).text;
    const tags = record.tags
      ?.map((tag) => sanitizeDisplayText(tag, undefined, 64))
      .filter((tag): tag is string => Boolean(tag))
      .slice(0, 16);
    const safeOpaqueRef =
      record.opaque_ref &&
      opaqueGrantTokenSchema.safeParse(record.opaque_ref).success &&
      !containsHostAbsolutePath(record.opaque_ref, true) &&
      !isSensitivePathDenied(record.opaque_ref, ALL_SENSITIVE_PATH_DENYLIST)
        ? record.opaque_ref
        : undefined;
    const meta = record.metadata ?? {};
    const mime = typeof meta.mime === 'string' && meta.mime.trim() && !hasControlChar(meta.mime) ? meta.mime.trim().slice(0, 160) : undefined;
    const width = typeof meta.width === 'number' && Number.isFinite(meta.width) && meta.width > 0 ? Math.round(meta.width) : undefined;
    const height = typeof meta.height === 'number' && Number.isFinite(meta.height) && meta.height > 0 ? Math.round(meta.height) : undefined;
    const durationMs =
      typeof meta.duration_ms === 'number' && Number.isFinite(meta.duration_ms) && meta.duration_ms >= 0
        ? meta.duration_ms
        : undefined;

    return assertNoHostPathInView({
      schema: LARES_ASSET_URI_SCHEMA,
      uri: parsed.uri,
      status: 'resolved',
      kind: 'asset_record',
      ref: record.asset_ref,
      ...(parsed.anchor ? { anchor: parsed.anchor } : {}),
      title,
      ...(summary ? { summary } : {}),
      domain: record.domain,
      health_state: record.health_state,
      ...(mime ? { mime } : {}),
      ...(record.size_bytes !== undefined ? { size_bytes: record.size_bytes } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
      ...(tags && tags.length > 0 ? { tags } : {}),
      ...(safeOpaqueRef ? { opaque_ref: safeOpaqueRef } : {}),
      created_at: record.observed_at,
      updated_at: record.updated_at,
    });
  }

  resolveOne(owner: string, uriOrRef: string, locked: boolean): ResolvedAssetView {
    const parsed = parseOrNormalizeUri(uriOrRef);
    if (!parsed.ok) {
      return assertNoHostPathInView({
        schema: LARES_ASSET_URI_SCHEMA,
        uri: safeInvalidDisplayUri(uriOrRef),
        status: 'invalid',
        error_code: 'invalid_argument',
        reason: sanitizeDisplayText(parsed.reason, 'Invalid asset URI.', 240) ?? 'Invalid asset URI.',
      });
    }

    const { kind, ref, uri, anchor } = parsed.value;
    if (kind === 'artifact') {
      const artifact = this.control.store.artifacts.get(ref);
      if (!artifact || artifact.owner_ref !== owner) {
        return assertNoHostPathInView({
          schema: LARES_ASSET_URI_SCHEMA,
          uri,
          status: 'not_found',
          kind: 'artifact',
          ref,
          ...(anchor ? { anchor } : {}),
          error_code: 'not_found',
          reason: 'Asset not found.',
        });
      }
      return this.resolveArtifactView(artifact, parsed.value, locked);
    }

    const registry = this.getRegistry();
    const record = registry?.getRecord(owner, ref);
    if (!record) {
      return assertNoHostPathInView({
        schema: LARES_ASSET_URI_SCHEMA,
        uri,
        status: 'not_found',
        kind: 'asset_record',
        ref,
        ...(anchor ? { anchor } : {}),
        error_code: 'not_found',
        reason: 'Asset not found.',
      });
    }
    return this.resolveAssetRecordView(record, parsed.value, locked);
  }

  resolveMany(owner: string, uris: readonly string[], locked: boolean): AssetResolveResponse {
    if (!Array.isArray(uris) || uris.length === 0) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'uris must be a non-empty array.');
    }
    if (uris.length > LARES_ASSET_RESOLVE_MAX_BATCH) {
      throw new ControlPlaneApiError(
        400,
        'invalid_argument',
        `uris exceeds maximum batch size of ${LARES_ASSET_RESOLVE_MAX_BATCH}.`,
      );
    }
    const items = uris.map((raw) => this.resolveOne(owner, typeof raw === 'string' ? raw : '', locked));
    return {
      schema: LARES_ASSET_URI_SCHEMA,
      items,
      total: items.length,
      device_locked: locked,
    };
  }

  readContent(
    owner: string,
    uriOrRef: string,
    opts: ReadAssetContentOptions = {},
    locked = false,
  ): ReadAssetContentResult {
    const parsed = parseOrNormalizeUri(uriOrRef);
    if (!parsed.ok) {
      throw new ControlPlaneApiError(400, 'invalid_argument', parsed.reason);
    }

    const offset = opts.offset ?? 0;
    if (!Number.isInteger(offset) || offset < 0) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'offset must be a non-negative integer.');
    }
    const requestedMax = opts.maxBytes ?? DEFAULT_ASSET_READ_MAX_BYTES;
    if (!Number.isFinite(requestedMax) || requestedMax <= 0) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'maxBytes must be a positive number.');
    }
    const maxBytes = Math.min(MAX_ASSET_READ_MAX_BYTES, Math.floor(requestedMax));
    if (opts.encoding !== undefined && opts.encoding !== 'utf-8' && opts.encoding !== 'base64') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'encoding must be utf-8 or base64.');
    }

    const { kind, ref, uri } = parsed.value;

    if (kind === 'artifact') {
      const artifact = this.control.store.artifacts.get(ref);
      if (!artifact || artifact.owner_ref !== owner) {
        throw new ControlPlaneApiError(404, 'not_found', 'Asset not found.');
      }
      if (locked && artifact.sensitivity === 'private') {
        throw new ControlPlaneApiError(
          423,
          'device_locked',
          'Device is locked; private artifact content is unavailable.',
          false,
          'unlock_device',
        );
      }
      if (isArtifactSensitive(artifact)) {
        throw new ControlPlaneApiError(403, 'sensitive_path_blocked', 'Asset matches sensitive path denylist.');
      }
      return this.readArtifactBytesResult(uri, artifact, offset, maxBytes, opts.encoding, locked);
    }

    const registry = this.getRegistry();
    const record = registry?.getRecord(owner, ref);
    if (!record) {
      throw new ControlPlaneApiError(404, 'not_found', 'Asset not found.');
    }
    if (locked && record.domain === 'file_workspace') {
      throw new ControlPlaneApiError(
        423,
        'device_locked',
        'Device is locked; workspace asset content is unavailable.',
        false,
        'unlock_device',
      );
    }
    if (isAssetRecordSensitive(record)) {
      throw new ControlPlaneApiError(403, 'sensitive_path_blocked', 'Asset matches sensitive path denylist.');
    }

    // If this AssetRecord bridges to an owned Artifact, delegate to the artifact bytes under all gates.
    const linkedArtifactRef =
      record.domain === 'artifact_knowledge' && typeof record.metadata?.artifact_ref === 'string'
        ? record.metadata.artifact_ref
        : undefined;
    if (linkedArtifactRef) {
      const linked = this.control.store.artifacts.get(linkedArtifactRef);
      if (linked && linked.owner_ref === owner) {
        if (locked && linked.sensitivity === 'private') {
          throw new ControlPlaneApiError(
            423,
            'device_locked',
            'Device is locked; private artifact content is unavailable.',
            false,
            'unlock_device',
          );
        }
        if (isArtifactSensitive(linked)) {
          throw new ControlPlaneApiError(403, 'sensitive_path_blocked', 'Asset matches sensitive path denylist.');
        }
        if (linked.content || linked.kind === 'web_link') {
          return this.readArtifactBytesResult(uri, linked, offset, maxBytes, opts.encoding, locked);
        }
      }
    }

    const sanitizedMeta = record.metadata ? sanitizeObjectForAgentJson(record.metadata) : { clean: undefined, redacted: false };
    const safeTitle = sanitizeDisplayText(record.display_name, record.asset_ref, 200) ?? record.asset_ref;
    const safeSummary = sanitizeBodyText(record.summary, 1000);
    const payloadObj = {
      schema: LARES_ASSET_URI_SCHEMA,
      uri,
      ref: record.asset_ref,
      domain: record.domain,
      display_name: safeTitle,
      health_state: record.health_state,
      ...(safeSummary.text ? { summary: safeSummary.text } : {}),
      ...(record.size_bytes !== undefined ? { size_bytes: record.size_bytes } : {}),
      ...(record.opaque_ref && opaqueGrantTokenSchema.safeParse(record.opaque_ref).success
        ? { opaque_ref: record.opaque_ref }
        : {}),
      ...(record.tags?.length ? { tags: record.tags.map((t) => sanitizeDisplayText(t, undefined, 64)).filter(Boolean) } : {}),
      ...(sanitizedMeta.clean ? { metadata: sanitizedMeta.clean } : {}),
      observed_at: record.observed_at,
      updated_at: record.updated_at,
    };
    const jsonBytes = new TextEncoder().encode(JSON.stringify(payloadObj, null, 2));
    const end = Math.min(jsonBytes.byteLength, offset + maxBytes);
    const slice = offset >= jsonBytes.byteLength ? new Uint8Array(0) : jsonBytes.subarray(offset, end);
    const truncated = end < jsonBytes.byteLength;
    const encoding = opts.encoding ?? 'utf-8';
    if (encoding === 'base64') {
      return {
        uri,
        ref: record.asset_ref,
        kind: record.domain,
        mime: 'application/json',
        size_bytes: jsonBytes.byteLength,
        truncated,
        encoding: 'base64',
        content: Buffer.from(slice).toString('base64'),
        redacted: sanitizedMeta.redacted || safeSummary.redacted,
      };
    }
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(slice);
    const stripped = stripSecretText(decoded);
    return {
      uri,
      ref: record.asset_ref,
      kind: record.domain,
      mime: 'application/json',
      size_bytes: jsonBytes.byteLength,
      truncated,
      encoding: 'utf-8',
      content: stripped.text,
      redacted: sanitizedMeta.redacted || safeSummary.redacted || stripped.dropped > 0,
    };
  }

  private readArtifactBytesResult(
    uri: string,
    artifact: StoredArtifact,
    offset: number,
    maxBytes: number,
    requestedEncoding: 'utf-8' | 'base64' | undefined,
    locked: boolean,
  ): ReadAssetContentResult {
    let rawBytes: Uint8Array;
    let effectiveMime = artifact.mime;
    if (artifact.content) {
      rawBytes = this.control.artifacts.readRawBytes(artifact.owner_ref, artifact.artifact_ref, locked).bytes;
    } else if (artifact.kind === 'web_link') {
      const payload = {
        title: sanitizeDisplayText(artifact.title, artifact.artifact_ref, 200) ?? artifact.artifact_ref,
        ...(artifact.preview.site ? { site: artifact.preview.site } : {}),
        ...(artifact.preview.url ? { url: artifact.preview.url } : {}),
      };
      rawBytes = new TextEncoder().encode(JSON.stringify(payload, null, 2));
      effectiveMime = 'application/json';
    } else {
      throw new ControlPlaneApiError(404, 'no_content', 'Artifact has no stored content.');
    }

    const totalSize = rawBytes.byteLength;
    const end = Math.min(totalSize, offset + maxBytes);
    const slice = offset >= totalSize ? new Uint8Array(0) : rawBytes.subarray(offset, end);
    const truncated = end < totalSize;
    const encoding: 'utf-8' | 'base64' =
      requestedEncoding ?? (isTextMimeOrKind(artifact.kind, effectiveMime) ? 'utf-8' : 'base64');

    if (encoding === 'base64') {
      return {
        uri,
        ref: artifact.artifact_ref,
        kind: artifact.kind,
        mime: effectiveMime,
        size_bytes: totalSize,
        truncated,
        encoding: 'base64',
        content: Buffer.from(slice).toString('base64'),
        redacted: false,
      };
    }

    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(slice);
    const stripped = stripSecretText(decoded);
    return {
      uri,
      ref: artifact.artifact_ref,
      kind: artifact.kind,
      mime: effectiveMime,
      size_bytes: totalSize,
      truncated,
      encoding: 'utf-8',
      content: stripped.text,
      redacted: stripped.dropped > 0,
    };
  }

  search(owner: string, query: AssetSearchQuery = {}, locked = false): { items: ResolvedAssetView[]; total: number } {
    const limitRaw = query.limit ?? DEFAULT_SEARCH_LIMIT;
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.trunc(limitRaw))) : DEFAULT_SEARCH_LIMIT;
    const needle = query.q?.trim().toLowerCase();
    const wantTag = query.tag?.trim().replace(/^#+/, '').toLowerCase();
    const wantCollection = query.collection?.trim();
    const wantKind = query.kind?.trim();
    const wantDomain = query.domain;

    const matched: ResolvedAssetView[] = [];

    // 1. Search owned Artifacts when domain filter allows it
    if (!wantDomain || wantDomain === 'artifact_knowledge') {
      const ownedArtifacts = [...this.control.store.artifacts.values()].filter((a) => a.owner_ref === owner);
      for (const a of ownedArtifacts) {
        if (isArtifactSensitive(a)) continue;
        if (wantKind && a.kind !== wantKind) continue;
        if (wantCollection && a.collection !== wantCollection) continue;
        if (wantTag && !(a.tags ?? []).some((t) => t.toLowerCase() === wantTag)) continue;

        const masked = locked && a.sensitivity === 'private';
        if (needle) {
          const hayParts = [a.artifact_ref, a.title, a.kind, a.mime, a.collection ?? '', ...(a.tags ?? [])];
          if (!masked) {
            if (a.preview.excerpt) hayParts.push(a.preview.excerpt);
            if (a.note) hayParts.push(a.note);
          }
          if (!hayParts.join(' ').toLowerCase().includes(needle)) continue;
        }

        const parsed: ParsedLaresAssetUri = {
          schema: LARES_ASSET_URI_SCHEMA,
          uri: formatLaresAssetUri(a.artifact_ref),
          kind: 'artifact',
          ref: a.artifact_ref,
        };
        matched.push(this.resolveArtifactView(a, parsed, locked));
      }
    }

    // 2. Search AssetRegistry records when kind/collection artifact-only filters are not set
    const registry = this.getRegistry();
    if (registry && !wantKind && !wantCollection) {
      let offset = 0;
      const pageLimit = 200;
      while (true) {
        const page = registry.listRecords(owner, { domain: wantDomain, limit: pageLimit, offset });
        for (const record of page.items) {
          if (isAssetRecordSensitive(record)) continue;
          if (wantTag && !(record.tags ?? []).some((t) => t.toLowerCase() === wantTag)) continue;

          const masked = locked && record.domain === 'file_workspace';
          if (needle) {
            const hayParts = masked
              ? [record.asset_ref, record.domain]
              : [record.asset_ref, record.display_name, record.summary ?? '', record.domain, ...(record.tags ?? [])];
            if (!hayParts.join(' ').toLowerCase().includes(needle)) continue;
          }

          const parsed: ParsedLaresAssetUri = {
            schema: LARES_ASSET_URI_SCHEMA,
            uri: formatLaresAssetUri(record.asset_ref),
            kind: 'asset_record',
            ref: record.asset_ref,
          };
          matched.push(this.resolveAssetRecordView(record, parsed, locked));
        }
        offset += page.items.length;
        if (offset >= page.total || page.items.length === 0) break;
      }
    }

    matched.sort((a, b) => {
      const ta = a.created_at ?? '';
      const tb = b.created_at ?? '';
      if (ta !== tb) return tb.localeCompare(ta);
      return a.uri.localeCompare(b.uri);
    });

    return {
      items: matched.slice(0, limit),
      total: matched.length,
    };
  }

  mintLinks(
    owner: string,
    refs: readonly string[],
    format?: 'uri' | 'markdown',
  ): { items: MintedAssetLinkItem[] } {
    if (!Array.isArray(refs) || refs.length === 0) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'refs must be a non-empty array.');
    }
    if (refs.length > LARES_ASSET_RESOLVE_MAX_BATCH) {
      throw new ControlPlaneApiError(
        400,
        'invalid_argument',
        `refs exceeds maximum batch size of ${LARES_ASSET_RESOLVE_MAX_BATCH}.`,
      );
    }
    if (format !== undefined && format !== 'uri' && format !== 'markdown') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'format must be uri or markdown.');
    }

    const items: MintedAssetLinkItem[] = [];
    for (const rawRef of refs) {
      const parsed = parseOrNormalizeUri(rawRef);
      if (!parsed.ok) {
        throw new ControlPlaneApiError(400, 'invalid_argument', parsed.reason);
      }
      const { kind, ref, anchor } = parsed.value;
      let safeTitle: string;
      if (kind === 'artifact') {
        const artifact = this.control.store.artifacts.get(ref);
        if (!artifact || artifact.owner_ref !== owner) {
          throw new ControlPlaneApiError(404, 'not_found', 'Asset not found.');
        }
        if (isArtifactSensitive(artifact)) {
          throw new ControlPlaneApiError(403, 'sensitive_path_blocked', 'Asset matches sensitive path denylist.');
        }
        safeTitle = sanitizeDisplayText(artifact.title, artifact.artifact_ref, 120) ?? artifact.artifact_ref;
      } else {
        const record = this.getRegistry()?.getRecord(owner, ref);
        if (!record) {
          throw new ControlPlaneApiError(404, 'not_found', 'Asset not found.');
        }
        if (isAssetRecordSensitive(record)) {
          throw new ControlPlaneApiError(403, 'sensitive_path_blocked', 'Asset matches sensitive path denylist.');
        }
        safeTitle = sanitizeDisplayText(record.display_name, record.asset_ref, 120) ?? record.asset_ref;
      }

      const uri = formatLaresAssetUri(ref, anchor);
      const markdown = formatLaresAssetMarkdownLink(ref, safeTitle, anchor);
      items.push({ ref, uri, markdown, title: safeTitle });
    }

    return { items };
  }

  buildPromptGroundingBlock(owner: string, text: string, locked: boolean): PromptGroundingResult {
    const extracted = extractLaresAssetUris(text);
    if (extracted.length === 0) {
      return { uris: [], artifact_refs: [], resolved: [], grounding_text: null };
    }

    const uris = extracted.map((item) => item.uri);
    const resolved = extracted.map((item) => this.resolveOne(owner, item.uri, locked));

    const artifactRefSet = new Set<string>();
    const lines: string[] = [];

    for (const view of resolved) {
      if (view.status === 'resolved') {
        if (view.kind === 'artifact' && view.ref) {
          artifactRefSet.add(view.ref);
        }
        const metaParts: string[] = [];
        if (view.artifact_kind) metaParts.push(view.artifact_kind);
        else if (view.domain) metaParts.push(view.domain);
        if (view.mime) metaParts.push(view.mime);
        if (view.width && view.height) metaParts.push(`${view.width}x${view.height}`);
        if (view.duration_ms !== undefined) metaParts.push(`${Math.round(view.duration_ms)}ms`);
        if (view.size_bytes !== undefined) metaParts.push(`${view.size_bytes}B`);
        const metaSuffix = metaParts.length > 0 ? ` (${metaParts.join(', ')})` : '';
        const previewSnippet = view.excerpt ?? view.summary;
        const snippetSuffix = previewSnippet
          ? ` — ${sanitizeBodyText(previewSnippet.replace(/\s+/g, ' ').trim(), 160).text ?? ''}`
          : '';
        lines.push(`- ${view.uri} | ${view.title ?? view.ref ?? 'asset'}${metaSuffix}${snippetSuffix}`);
      } else if (view.status === 'locked') {
        lines.push(`- ${view.uri} | [locked: unlock device to access]`);
      }
    }

    if (lines.length === 0) {
      return {
        uris,
        artifact_refs: [...artifactRefSet],
        resolved,
        grounding_text: null,
      };
    }

    const rawBlock = `[Referenced Assets]\n${lines.join('\n')}`;
    const safeBlock = sanitizeBodyText(rawBlock, 8192).text ?? null;

    return {
      uris,
      artifact_refs: [...artifactRefSet],
      resolved,
      grounding_text: safeBlock,
    };
  }
}

export function assetUriResolverFor(control: ControlPlane): AgentAssetResolver {
  let resolver = resolverCache.get(control);
  if (!resolver) {
    resolver = new AgentAssetResolver(control);
    resolverCache.set(control, resolver);
  }
  return resolver;
}
