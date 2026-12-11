/**
 * lares.asset_uri.v1 / lares.spatial_index.v1 / lares.asset_preview_slot.v1 / lares.asset_preview_frame.v1
 *
 * Spatial Asset Canvas, Agent Native Opaque Asset URI & On-Demand Preview Plugin Slots v1 共享契约。
 *
 * 核心不变量（Fail-Closed）：
 * - 规范不透明资产 URI 支持八类资产引用、可选版本与安全定位锚点
 *   `#(page|t|line|slot)=[A-Za-z0-9._-]{1,32}`；严格拒绝宿主机绝对路径、`..`、`/`、`\`、`%2f`、`%5c`、
 *   控制字符及 `ALL_SENSITIVE_PATH_DENYLIST` 命中项。
 * - 任何解析响应、空间索引卡片与跨帧消息载荷严禁携带或暴露宿主机绝对路径字段或字面量。
 * - 预览插件槽位强制 `tier: 'ui_sandbox'`、内联 HTML（<= 256 KiB，禁止外链脚本）与 `artifact.read` 权限。
 * - 本文件严禁出现硬编码十六进制颜色字面量（遵循 scripts/check-ui-selectors.mjs 门禁）。
 */

import { z } from 'zod'
import {
  ALL_SENSITIVE_PATH_DENYLIST,
  assetDomainSchema,
  assetHealthStateSchema,
  createListEnvelopeSchema,
  isSensitivePathDenied,
  isoDateTimeSchema,
  opaqueGrantTokenSchema,
} from './assets-hub.js'

// ---------------------------------------------------------------- Schema & 常量

export const LARES_ASSET_URI_SCHEMA = 'lares.asset_uri.v1' as const
export const SPATIAL_INDEX_SCHEMA = 'lares.spatial_index.v1' as const
export const ASSET_PREVIEW_SLOT_SCHEMA = 'lares.asset_preview_slot.v1' as const
export const ASSET_PREVIEW_FRAME_SCHEMA = 'lares.asset_preview_frame.v1' as const
export const LARES_ASSET_URI_PREFIX = 'lares://asset/' as const

/** 能力位（`features.*`，缺省按 false fail-closed） */
export const SPATIAL_CANVAS_CAPABILITY_FLAGS = [
  'spatial_canvas_v1',
  'agent_asset_uri_v1',
  'asset_preview_plugins_v1',
] as const
export type SpatialCanvasCapabilityFlag = (typeof SPATIAL_CANVAS_CAPABILITY_FLAGS)[number]

export const LARES_ASSET_URI_MAX_EXTRACT = 32 as const
export const LARES_ASSET_RESOLVE_MAX_BATCH = 32 as const
export const ASSET_PREVIEW_SLOT_MIN_BYTES = 1024 as const
export const ASSET_PREVIEW_SLOT_MAX_BYTES = 33_554_432 as const
export const ASSET_PREVIEW_SLOT_DEFAULT_MAX_BYTES = 12_582_912 as const
export const ASSET_PREVIEW_ENTRY_HTML_MAX_BYTES = 262_144 as const
export const ASSET_PREVIEW_TIMEOUT_MS = 8_000 as const
export const ASSET_PREVIEW_OWNER_QUOTA = 32 as const

export const SPATIAL_ASSET_API = {
  spatialIndex: 'GET /v1/artifacts/spatial-index',
  thumbnail: 'GET /v1/artifacts/:ref/thumb',
  resolve: 'POST /v1/assets/resolve',
  previewSlots: 'GET /v1/asset-preview-slots',
} as const

export const FORBIDDEN_HOST_PATH_KEYS = [
  'host_path',
  'absolute_path',
  'rootPath',
  'root_path',
  'local_path',
  'fs_path',
] as const

// ---------------------------------------------------------------- 安全校验原语

export function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function stripControlChars(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    out += code <= 0x1f || code === 0x7f ? ' ' : value[i]
  }
  return out
}

const ENCODED_SLASH_RE = /%2f|%5c/i
const HOST_ABS_PATH_START_RE = /^(?:\/|~\/|[A-Za-z]:[\\/]|\\\\|file:\/\/)/i
const EMBEDDED_HOST_ABS_PATH_RE =
  /(?:^|[\s"'([=:,])(?:(?:\/(?:Users|home|root|etc|var|tmp|opt|srv|mnt|media|private|Volumes|Library|Applications|System|proc|sys|dev)(?:\/|$))|~\/|[A-Za-z]:[\\/]|\\\\[A-Za-z0-9._-]+\\|file:\/\/)/i
const LEADING_UNIX_MULTI_SEG_RE = /^\/(?!\/)[^\s/]+\/[^\s]*/

const opaqueId = /[\w-]{3,80}/.source
const bareAssetRef = '(?:art|ast|skl|mem|app|tpl|preset|cpk)_' + opaqueId
const versionedAssetRef = '(' + bareAssetRef + ')(?:@(' + opaqueId + '))?'
export const ASSET_REF_RE = new RegExp('^' + versionedAssetRef + '$')
const bareAssetRefRe = new RegExp('^' + bareAssetRef + '$')
export const ASSET_VERSION_ID_RE = new RegExp('^' + opaqueId + '$')
const ANCHOR_RE = /^(page|t|line|slot)=([A-Za-z0-9._-]{1,32})$/
export const LARES_ASSET_URI_RE = new RegExp(
  '^lares://asset/' + versionedAssetRef + '(?:#' + ANCHOR_RE.source.slice(1, -1) + ')?$',
)

const ARTIFACT_API_PATH_RE = /^\/v1\/artifacts\/[A-Za-z0-9._~%-]{1,120}\/(?:content|thumb)(?:\?[A-Za-z0-9_=&.-]{1,120})?$/
const ARTIFACT_THUMB_PATH_RE = /^\/v1\/artifacts\/[A-Za-z0-9._~%-]{1,120}\/thumb(?:\?[A-Za-z0-9_=&.-]{1,120})?$/
const SAFE_HTTP_URL_RE = /^https?:\/\/[^\s]+$/i
const REMOTE_SCRIPT_OR_LINK_RE = /<script\b[^>]*\bsrc\s*=|\b(?:href|src)\s*=\s*["']?(?:https?:)?\/\//i
const ALLOW_SAME_ORIGIN_RE = /\ballow-same-origin\b/i
const MIME_TYPE_RE = /^[a-z0-9][a-z0-9.+-]{0,63}\/[a-z0-9][a-z0-9.+-]{0,127}$/i
const EXTENSION_RE = /^[a-z0-9]{1,16}$/
const SLOT_PART_RE = /^[A-Za-z0-9._-]{1,64}$/
const ASSET_PREVIEW_SLOT_REF_RE = /^asset_preview:[A-Za-z0-9._-]{1,64}:[A-Za-z0-9._-]{1,64}$/
const SHA256_DIGEST_RE = /^(?:sha256:)?[0-9a-f]{64}$/i

const nonEmptyText = z.string().trim().min(1)
const nonNegInt = z.number().int().nonnegative()

export interface AssetUriValidationIssue {
  fieldPath: string
  message: string
}

export type AssetUriParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'invalid_argument'; reason: string; issues: AssetUriValidationIssue[] }

function failInvalid(reason: string, fieldPath = '$'): AssetUriParseResult<never> {
  return {
    ok: false,
    code: 'invalid_argument',
    reason,
    issues: [{ fieldPath, message: reason }],
  }
}

export function parseWithSchema<T>(schema: z.ZodType<T>, raw: unknown): AssetUriParseResult<T> {
  const parsed = schema.safeParse(raw)
  if (parsed.success) {
    return { ok: true, value: parsed.data }
  }
  const issues: AssetUriValidationIssue[] = parsed.error.issues.map((issue) => ({
    fieldPath: issue.path.join('.') || '$',
    message: issue.message,
  }))
  return {
    ok: false,
    code: 'invalid_argument',
    reason: issues.map((issue) => `${issue.fieldPath}: ${issue.message}`).join('; '),
    issues,
  }
}

/** 检测字符串是否包含宿主机绝对路径（strict=true 时任意前导 `/` 亦视为非法） */
export function containsHostAbsolutePath(value: string, strict = true): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  if (strict && HOST_ABS_PATH_START_RE.test(trimmed)) return true
  if (!strict && LEADING_UNIX_MULTI_SEG_RE.test(trimmed)) return true
  return EMBEDDED_HOST_ABS_PATH_RE.test(trimmed)
}

/** 检测对象或字符串载荷深层是否包含禁止的宿主机路径键或宿主机绝对路径值（排除安全的 /v1/artifacts/ 相对路由） */
export function hasForbiddenHostPathDeep(value: unknown, keyName?: string): boolean {
  if (typeof value === 'string') {
    if (keyName === 'content_path' || keyName === 'thumb_path') {
      return !isSafeArtifactApiPath(value)
    }
    if (keyName === 'url') {
      return !SAFE_HTTP_URL_RE.test(value) || EMBEDDED_HOST_ABS_PATH_RE.test(value)
    }
    const strict = keyName !== 'excerpt' && keyName !== 'summary'
    return containsHostAbsolutePath(value, strict)
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenHostPathDeep(item, keyName))
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if ((FORBIDDEN_HOST_PATH_KEYS as readonly string[]).includes(k) && v !== undefined) {
        return true
      }
      if (hasForbiddenHostPathDeep(v, k)) return true
    }
  }
  return false
}

/** 校验 `/v1/artifacts/...` 相对 API 路径安全性（禁止路径遍历、反斜杠、编码斜杠与控制字符） */
export function isSafeArtifactApiPath(value: string): boolean {
  if (!value || hasControlChar(value)) return false
  if (value.includes('..') || value.includes('\\') || value.includes('//') || ENCODED_SLASH_RE.test(value)) {
    return false
  }
  return ARTIFACT_API_PATH_RE.test(value)
}

/** 规范化 `ArtifactPreview.thumb_path`（必须以 `/v1/artifacts/` 开头且不含遍历/控制字符） */
export function normalizeArtifactThumbPath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const value = raw.trim()
  if (!value || !value.startsWith('/v1/artifacts/')) return undefined
  if (hasControlChar(value) || value.includes('..') || value.includes('\\') || value.includes('//') || ENCODED_SLASH_RE.test(value)) {
    return undefined
  }
  return ARTIFACT_THUMB_PATH_RE.test(value) ? value : undefined
}

/** 规范化主色 HSL 元组 `[0..360, 0..100, 0..100]`（Overview Canvas LOD 语义底色，零硬编码颜色） */
export type DominantHsl = [number, number, number]

export const dominantHslSchema = z.tuple([
  z.number().finite().min(0).max(360),
  z.number().finite().min(0).max(100),
  z.number().finite().min(0).max(100),
])

export function normalizeDominantHsl(raw: unknown): DominantHsl | undefined {
  if (!Array.isArray(raw) || raw.length !== 3) return undefined
  const [h, s, l] = raw
  if (typeof h !== 'number' || typeof s !== 'number' || typeof l !== 'number') return undefined
  if (!Number.isFinite(h) || !Number.isFinite(s) || !Number.isFinite(l)) return undefined
  if (h < 0 || h > 360 || s < 0 || s > 100 || l < 0 || l > 100) return undefined
  return [Math.round(h * 10) / 10, Math.round(s * 10) / 10, Math.round(l * 10) / 10]
}

const safeDisplayTextSchema = z
  .string()
  .trim()
  .min(1)
  .refine((v) => !hasControlChar(v), { message: 'must not contain control characters' })
  .refine((v) => !containsHostAbsolutePath(v, true), { message: 'must not contain a host absolute path' })

const safeBodyTextSchema = z
  .string()
  .refine((v) => !containsHostAbsolutePath(v, false), { message: 'must not contain a host absolute path' })

const safeOpaqueRefSchema = z
  .string()
  .refine((v) => bareAssetRefRe.test(v), { message: 'must be a valid opaque asset reference' })

const safeArtifactContentPathSchema = z
  .string()
  .refine((v) => v.startsWith('/v1/artifacts/') && isSafeArtifactApiPath(v), {
    message: 'content_path must be a safe /v1/artifacts/ path',
  })

const safeArtifactThumbPathSchema = z
  .string()
  .refine((v) => normalizeArtifactThumbPath(v) === v, {
    message: 'thumb_path must be a safe /v1/artifacts/<ref>/thumb path',
  })

const forbiddenHostPathFields = {
  host_path: z.never().optional(),
  absolute_path: z.never().optional(),
  rootPath: z.never().optional(),
  root_path: z.never().optional(),
  local_path: z.never().optional(),
  fs_path: z.never().optional(),
}

// ---------------------------------------------------------------- 1. Opaque Agent Asset URI (lares.asset_uri.v1)

export const ASSET_URI_KINDS = ['artifact', 'asset_record'] as const
export type AssetUriKind = (typeof ASSET_URI_KINDS)[number]

export const ASSET_URI_ANCHOR_KEYS = ['page', 't', 'line', 'slot'] as const
export type AssetUriAnchorKey = (typeof ASSET_URI_ANCHOR_KEYS)[number]

export interface ParsedLaresAssetUri {
  schema: typeof LARES_ASSET_URI_SCHEMA
  uri: string
  kind: AssetUriKind
  ref: string
  asset_ref?: string
  version_id?: string
  anchor?: string
  anchor_key?: AssetUriAnchorKey
  anchor_value?: string
}

export type LaresAssetAnchorInput =
  | string
  | {
      key: AssetUriAnchorKey
      value: string | number
    }

function isSensitiveUriSegment(value: string): boolean {
  if (!value) return false
  const strippedTrailingDots = value.replace(/\.+$/, '')
  if (
    isSensitivePathDenied(value, ALL_SENSITIVE_PATH_DENYLIST) ||
    (strippedTrailingDots && isSensitivePathDenied(strippedTrailingDots, ALL_SENSITIVE_PATH_DENYLIST))
  ) {
    return true
  }
  const lower = value.toLowerCase()
  return (
    lower.includes('.ssh') ||
    lower.includes('.gnupg') ||
    lower.includes('.aws/credentials') ||
    lower.includes('.kube/config') ||
    lower.includes('keychains')
  )
}

/**
 * 严格解析不透明资产 URI（Fail-Closed）：
 * - 合法格式：lares://asset/<ref>[@<version_id>][#<anchor>]
 * - 严禁宿主机路径、`..`、`/`、`\`、`%2f`、`%5c`、控制字符与敏感路径模式。
 */
export function parseLaresAssetUri(raw: unknown): AssetUriParseResult<ParsedLaresAssetUri> {
  if (typeof raw !== 'string') {
    return failInvalid('asset URI must be a string')
  }
  if (!raw || hasControlChar(raw)) {
    return failInvalid('asset URI must be non-empty and free of control characters')
  }
  if (raw !== raw.trim()) {
    return failInvalid('asset URI must not have leading or trailing whitespace')
  }
  if (HOST_ABS_PATH_START_RE.test(raw)) {
    return failInvalid('raw host absolute path is forbidden; use an opaque lares://asset/<ref> URI')
  }
  if (raw.includes('..') || raw.includes('\\') || raw.includes('~') || ENCODED_SLASH_RE.test(raw)) {
    return failInvalid('asset URI contains forbidden path traversal or encoded separator sequences')
  }
  if (!raw.startsWith(LARES_ASSET_URI_PREFIX)) {
    return failInvalid(`asset URI must start with ${LARES_ASSET_URI_PREFIX}`)
  }

  const remainder = raw.slice(LARES_ASSET_URI_PREFIX.length)
  if (!remainder) {
    return failInvalid('asset URI is missing opaque asset reference')
  }
  if (remainder.includes('/')) {
    return failInvalid('asset URI must not contain path separators after prefix')
  }

  const hashIdx = remainder.indexOf('#')
  const refPart = hashIdx === -1 ? remainder : remainder.slice(0, hashIdx)
  const anchorPart = hashIdx === -1 ? undefined : remainder.slice(hashIdx + 1)

  if (isSensitiveUriSegment(refPart) || (anchorPart !== undefined && isSensitiveUriSegment(anchorPart))) {
    return failInvalid('asset URI matches sensitive path denylist')
  }

  const match = LARES_ASSET_URI_RE.exec(raw)
  if (!match) {
    return failInvalid(
      'asset URI must match lares://asset/<asset_ref>[@<version_id>][#(page|t|line|slot)=<safe_value>]',
    )
  }

  const ref = match[1]!
  const versionId = match[2]
  if (versionId && isSensitiveUriSegment(versionId)) return failInvalid('forbidden asset version identifier')
  const anchorKey = match[3] as AssetUriAnchorKey | undefined
  const anchorValue = match[4]

  if (anchorValue !== undefined) {
    if (
      anchorValue.includes('..') ||
      anchorValue.startsWith('.') ||
      anchorValue.endsWith('.') ||
      isSensitiveUriSegment(anchorValue)
    ) {
      return failInvalid('asset URI anchor matches forbidden or sensitive pattern')
    }
  }

  const kind: AssetUriKind = ref.startsWith('art_') ? 'artifact' : 'asset_record'
  const anchor = anchorKey && anchorValue !== undefined ? `${anchorKey}=${anchorValue}` : undefined

  return {
    ok: true,
    value: {
      schema: LARES_ASSET_URI_SCHEMA,
      uri: raw,
      kind,
      ref,
      asset_ref: ref,
      ...(versionId ? { version_id: versionId } : {}),
      ...(anchor ? { anchor, anchor_key: anchorKey, anchor_value: anchorValue } : {}),
    },
  }
}

export function isLaresAssetUri(raw: unknown): boolean {
  return parseLaresAssetUri(raw).ok
}

export const laresAssetUriSchema = z
  .string()
  .refine((v) => parseLaresAssetUri(v).ok, {
    message: 'must be a valid opaque lares://asset/<asset_ref>[@<version_id>] URI without traversal or sensitive patterns',
  })

function normalizeAnchorInput(anchor?: LaresAssetAnchorInput): string | undefined {
  if (anchor === undefined) return undefined
  if (typeof anchor === 'string') {
    const cleaned = anchor.startsWith('#') ? anchor.slice(1) : anchor
    if (!cleaned) return undefined
    if (hasControlChar(cleaned) || !ANCHOR_RE.test(cleaned)) {
      throw new Error(`invalid_argument: invalid asset URI anchor "${anchor}"`)
    }
    return cleaned
  }
  const valueStr = String(anchor.value)
  const combined = `${anchor.key}=${valueStr}`
  if (hasControlChar(combined) || !ANCHOR_RE.test(combined)) {
    throw new Error(`invalid_argument: invalid asset URI anchor "${combined}"`)
  }
  return combined
}

/** 构造规范 `lares://asset/<ref>[#anchor]`，输入不合法时立即 fail-closed 抛出错误 */
export function formatLaresAssetUri(ref: string, anchor?: LaresAssetAnchorInput): string {
  if (typeof ref !== 'string' || !ASSET_REF_RE.test(ref)) throw new Error('invalid_argument: invalid asset reference')
  const normalizedAnchor = normalizeAnchorInput(anchor)
  const candidate = normalizedAnchor
    ? `${LARES_ASSET_URI_PREFIX}${ref}#${normalizedAnchor}`
    : `${LARES_ASSET_URI_PREFIX}${ref}`
  const parsed = parseLaresAssetUri(candidate)
  if (!parsed.ok) {
    throw new Error(`invalid_argument: ${parsed.reason}`)
  }
  return parsed.value.uri
}

/** 构造次级 Markdown 引用 `[safeTitle](lares://asset/<ref>[#anchor])`，自动脱敏标题并过滤宿主路径 */
export function formatLaresAssetMarkdownLink(
  ref: string,
  title?: string,
  anchor?: LaresAssetAnchorInput,
): string {
  const uri = formatLaresAssetUri(ref, anchor)
  const cleanedTitle =
    typeof title === 'string'
      ? stripControlChars(title)
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120)
      : ''
  const safeLabel =
    cleanedTitle && !containsHostAbsolutePath(cleanedTitle, true) && !isSensitivePathDenied(cleanedTitle)
      ? cleanedTitle.replace(/([\\[\]()])/g, '\\$1')
      : ref
  return `[${safeLabel}](${uri})`
}

const URI_CANDIDATE_RE = /lares:\/\/asset\/[^\s"'<>()[\]{},;!?，。；！？、]+/gi

/**
 * 从自由文本（聊天输入、Prompt、Markdown 等）中安全提取并去重 `lares://asset/...` URI，
 * 默认上限 32 条。对包含非法遍历后缀的 token 整段拒绝，防止截断误提取。
 */
export function extractLaresAssetUris(
  text: string,
  maxCount: number = LARES_ASSET_URI_MAX_EXTRACT,
): ParsedLaresAssetUri[] {
  if (typeof text !== 'string' || !text) return []
  const cap = Math.min(LARES_ASSET_URI_MAX_EXTRACT, Math.max(0, Math.floor(maxCount)))
  if (cap === 0) return []

  const results: ParsedLaresAssetUri[] = []
  const seen = new Set<string>()
  URI_CANDIDATE_RE.lastIndex = 0

  let match: RegExpExecArray | null
  while ((match = URI_CANDIDATE_RE.exec(text)) !== null) {
    let candidate = match[0]
    // 剥离自然语言句末单个句号或冒号（绝不剥离 `..`，且若剥离后不合法则直接拒绝，绝不回退未剥离串）
    if ((candidate.endsWith('.') && !candidate.endsWith('..')) || candidate.endsWith(':')) {
      candidate = candidate.slice(0, -1)
    }
    const parsed = parseLaresAssetUri(candidate)
    if (!parsed.ok) continue
    if (seen.has(parsed.value.uri)) continue
    seen.add(parsed.value.uri)
    results.push(parsed.value)
    if (results.length >= cap) break
  }

  return results
}

// ---------------------------------------------------------------- 2. Agent Asset Resolution (POST /v1/assets/resolve)

export const RESOLVED_ASSET_STATUSES = [
  'resolved',
  'locked',
  'not_found',
  'sensitive_blocked',
  'denied',
  'invalid',
] as const
export type ResolvedAssetStatus = (typeof RESOLVED_ASSET_STATUSES)[number]
export const resolvedAssetStatusSchema = z.enum(RESOLVED_ASSET_STATUSES)

export const RESOLVED_ASSET_ERROR_CODES = [
  'invalid_argument',
  'not_found',
  'device_locked',
  'sensitive_path_blocked',
  'permission_denied',
] as const
export type ResolvedAssetErrorCode = (typeof RESOLVED_ASSET_ERROR_CODES)[number]

export const SPATIAL_ARTIFACT_KINDS = [
  'image',
  'audio',
  'video',
  'document',
  'markdown',
  'code',
  'table',
  'web_link',
  'file',
  'model',
  'html',
  'react',
  'mermaid',
  'svg',
  'office_doc',
  'diff',
  'unsupported',
] as const
export type SpatialArtifactKind = (typeof SPATIAL_ARTIFACT_KINDS)[number]
export const spatialArtifactKindSchema = z.enum(SPATIAL_ARTIFACT_KINDS)

const assetSensitivitySchema = z.enum(['public', 'personal', 'sensitive', 'private', 'secret'])

export const resolvedAssetViewSchema = z
  .object({
    schema: z.literal(LARES_ASSET_URI_SCHEMA).default(LARES_ASSET_URI_SCHEMA),
    uri: safeDisplayTextSchema.max(256),
    status: resolvedAssetStatusSchema,
    version_id: z.string().regex(ASSET_VERSION_ID_RE).optional(),
    asset_kind: z.enum(['artifact', 'workspace_file', 'skill', 'memory', 'prompt_app', 'blueprint', 'bot_preset', 'context_pack']).optional(),
    kind: z.enum(ASSET_URI_KINDS).optional(),
    ref: safeOpaqueRefSchema.optional(),
    anchor: z
      .string()
      .refine((v) => {
        const m = ANCHOR_RE.exec(v)
        if (!m) return false
        const val = m[2]!
        return !val.includes('..') && !val.startsWith('.') && !val.endsWith('.') && !isSensitiveUriSegment(val)
      }, {
        message: 'anchor must be a safe locator',
      })
      .optional(),
    title: safeDisplayTextSchema.max(200).optional(),
    summary: safeBodyTextSchema.max(1000).optional(),
    excerpt: safeBodyTextSchema.max(2000).optional(),
    redacted_preview: safeDisplayTextSchema.max(240).optional(),
    artifact_kind: spatialArtifactKindSchema.optional(),
    domain: assetDomainSchema.optional(),
    health_state: assetHealthStateSchema.optional(),
    mime: nonEmptyText.max(160).optional(),
    size_bytes: z.number().finite().nonnegative().optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    duration_ms: z.number().finite().nonnegative().optional(),
    dominant_hsl: dominantHslSchema.optional(),
    sensitivity: assetSensitivitySchema.optional(),
    tags: z.array(safeDisplayTextSchema.max(64)).max(16).optional(),
    collection: safeDisplayTextSchema.max(120).optional(),
    opaque_ref: opaqueGrantTokenSchema
      .refine((v) => !containsHostAbsolutePath(v, true) && !isSensitivePathDenied(v), {
        message: 'opaque_ref must not contain host paths or sensitive path segments',
      })
      .optional(),
    thumb_path: safeArtifactThumbPathSchema.optional(),
    content_path: safeArtifactContentPathSchema.optional(),
    created_at: isoDateTimeSchema.optional(),
    updated_at: isoDateTimeSchema.optional(),
    truncated: z.boolean().optional(),
    error_code: z.enum(RESOLVED_ASSET_ERROR_CODES).optional(),
    reason: safeDisplayTextSchema.max(240).optional(),
    ...forbiddenHostPathFields,
  })
  .superRefine((val, ctx) => {
    if (val.status === 'resolved') {
      if (!parseLaresAssetUri(val.uri).ok) {
        ctx.addIssue({
          code: 'custom',
          path: ['uri'],
          message: 'resolved asset must have a valid opaque lares://asset/<ref> URI',
        })
      }
      if (!val.kind) {
        ctx.addIssue({
          code: 'custom',
          path: ['kind'],
          message: 'resolved asset requires kind',
        })
      }
      if (!val.ref) {
        ctx.addIssue({
          code: 'custom',
          path: ['ref'],
          message: 'resolved asset requires ref',
        })
      }
    }
    if (val.status === 'locked' && val.excerpt !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['excerpt'],
        message: 'locked asset must not expose excerpt content',
      })
    }
  })

export type ResolvedAssetView = z.infer<typeof resolvedAssetViewSchema>

export const assetResolveRequestSchema = z.object({
  uris: z.array(z.string().min(1).max(256)).min(1).max(LARES_ASSET_RESOLVE_MAX_BATCH),
  include_excerpt: z.boolean().optional(),
})
export type AssetResolveRequest = z.infer<typeof assetResolveRequestSchema>

export const assetResolveResponseSchema = z.object({
  schema: z.literal(LARES_ASSET_URI_SCHEMA).default(LARES_ASSET_URI_SCHEMA),
  items: z.array(resolvedAssetViewSchema),
  total: nonNegInt,
  device_locked: z.boolean().optional(),
})
export type AssetResolveResponse = z.infer<typeof assetResolveResponseSchema>

// ---------------------------------------------------------------- 3. Spatial Asset Index (lares.spatial_index.v1)

export function normalizeAssetLibraryFields(r: Record<string, unknown>) {
  const rating = typeof r.rating === 'number' && Number.isInteger(r.rating) && r.rating >= 1 && r.rating <= 5 ? r.rating as 1 | 2 | 3 | 4 | 5 : undefined
  const trashedAt = typeof r.trashed_at === 'string' && isoDateTimeSchema.safeParse(r.trashed_at).success ? r.trashed_at : undefined
  const seenAt = typeof r.seen_at === 'string' && isoDateTimeSchema.safeParse(r.seen_at).success ? r.seen_at : undefined
  const swatches = Array.isArray(r.palette_hsl) ? r.palette_hsl : []
  const rawWeights = Array.isArray(r.palette_weights) && r.palette_weights.length === swatches.length && r.palette_weights.every((w) => typeof w === 'number' && Number.isFinite(w) && w >= 0 && w <= 1) ? r.palette_weights : undefined
  const paletteHsl: DominantHsl[] = []
  const paletteWeights: number[] = []
  for (let i = 0; i < swatches.length && paletteHsl.length < 5; i += 1) {
    const color = normalizeDominantHsl(swatches[i])
    if (!color) continue
    paletteHsl.push(color)
    if (rawWeights) paletteWeights.push(rawWeights[i])
  }
  const dupGroup = typeof r.dup_group === 'string' && /^dup_[a-f0-9]{16}$/.test(r.dup_group) ? r.dup_group : undefined
  const pileRef = typeof r.pile_ref === 'string' && /^pile_[A-Za-z0-9_-]{8,40}$/.test(r.pile_ref) ? r.pile_ref : undefined
  const pileCover = typeof r.pile_cover === 'boolean' ? r.pile_cover : undefined
  const pileOrder = typeof r.pile_order === 'number' && Number.isInteger(r.pile_order) && r.pile_order >= 0 && r.pile_order <= 9999 ? r.pile_order : undefined

  return {
    ...(rating !== undefined ? { rating } : {}),
    ...(trashedAt ? { trashed_at: trashedAt } : {}),
    ...(seenAt ? { seen_at: seenAt } : {}),
    ...(paletteHsl.length ? { palette_hsl: paletteHsl } : {}),
    ...(paletteHsl.length && rawWeights ? { palette_weights: paletteWeights } : {}),
    ...(dupGroup ? { dup_group: dupGroup } : {}),
    ...(pileRef ? { pile_ref: pileRef } : {}),
    ...(pileCover !== undefined ? { pile_cover: pileCover } : {}),
    ...(pileOrder !== undefined ? { pile_order: pileOrder } : {}),
  }
}

export const spatialAssetCardSchema = z.object({
  artifact_ref: safeOpaqueRefSchema,
  agent_uri: laresAssetUriSchema,
  kind: spatialArtifactKindSchema,
  title: safeDisplayTextSchema.max(200),
  mime: nonEmptyText.max(160),
  size_bytes: z.number().finite().nonnegative(),
  created_at: isoDateTimeSchema,
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  duration_ms: z.number().finite().nonnegative().optional(),
  dominant_hsl: dominantHslSchema.optional(),
  sensitivity: z.enum(['public', 'private']),
  tags: z.array(safeDisplayTextSchema.max(64)).max(16).optional(),
  collection: safeDisplayTextSchema.max(120).optional(),
  bot_ref: safeDisplayTextSchema.max(96).optional(),
  run_ref: safeDisplayTextSchema.max(96).optional(),
  team_ref: safeDisplayTextSchema.max(96).optional(),
  thread_ref: safeDisplayTextSchema.max(96).optional(),
  todo_ref: safeDisplayTextSchema.max(96).optional(),
  thumb_path: safeArtifactThumbPathSchema.optional(),
  content_path: safeArtifactContentPathSchema,
  revision: nonNegInt.optional(),
  rating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]).optional(),
  trashed_at: isoDateTimeSchema.optional(),
  seen_at: isoDateTimeSchema.optional(),
  palette_hsl: z.array(dominantHslSchema).min(1).max(5).optional(),
  palette_weights: z.array(z.number().finite().min(0).max(1)).max(5).optional(),
  dup_group: z.string().regex(/^dup_[a-f0-9]{16}$/).optional(),
  pile_ref: z.string().regex(/^pile_[A-Za-z0-9_-]{8,40}$/).optional(),
  pile_cover: z.boolean().optional(),
  pile_order: z.number().int().min(0).max(9999).optional(),
  excerpt: safeBodyTextSchema.max(280).optional(),
  language: safeDisplayTextSchema.max(48).optional(),
  row_count: nonNegInt.optional(),
  site: safeDisplayTextSchema.max(120).optional(),
  url: z.string().regex(SAFE_HTTP_URL_RE, 'url must be an http(s) URL').max(2048).optional(),
  poster_ref: safeDisplayTextSchema.max(96).optional(),
  ...forbiddenHostPathFields,
})
export type SpatialAssetCard = z.infer<typeof spatialAssetCardSchema>

export const spatialAssetIndexResponseSchema = z.object({
  schema: z.literal(SPATIAL_INDEX_SCHEMA).default(SPATIAL_INDEX_SCHEMA),
  items: z.array(spatialAssetCardSchema),
  total: nonNegInt,
  cursor: z.string().nullable().optional(),
  next_cursor: z.string().nullable().optional(),
  has_more: z.boolean().optional(),
  device_locked: z.boolean().optional(),
})
export type SpatialAssetIndexResponse = z.infer<typeof spatialAssetIndexResponseSchema>

function safeOptText(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || hasControlChar(trimmed) || containsHostAbsolutePath(trimmed, true)) return undefined
  return trimmed.slice(0, maxLen)
}

function safeOptPosInt(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return undefined
  return Math.round(raw)
}

function safeOptNonNegNum(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return undefined
  return raw
}

/**
 * 将原始空间索引条目规范化为安全的 `SpatialAssetCard`（Fail-Closed）：
 * - 拒绝非 `art_*`/`ast_*` ref 或包含禁止宿主路径键的对象；
 * - 未知 `kind` 映射为 `'unsupported'`，未知 `sensitivity` 映射为 `'private'`；
 * - 安全校验 `dominant_hsl`、`thumb_path`、`content_path` 与 `agent_uri`。
 */
export function normalizeSpatialAssetCard(raw: unknown): SpatialAssetCard | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>

  for (const forbiddenKey of FORBIDDEN_HOST_PATH_KEYS) {
    if (r[forbiddenKey] !== undefined) return undefined
  }

  const ref = typeof r.artifact_ref === 'string' ? r.artifact_ref.trim() : ''
  if (!bareAssetRefRe.test(ref)) return undefined

  let agentUri: string
  if (r.agent_uri !== undefined) {
    const parsedUri = parseLaresAssetUri(r.agent_uri)
    if (!parsedUri.ok || parsedUri.value.ref !== ref) return undefined
    agentUri = parsedUri.value.uri
  } else {
    agentUri = formatLaresAssetUri(ref)
  }

  const title = safeOptText(r.title, 200)
  if (!title) return undefined

  const createdAt = typeof r.created_at === 'string' ? r.created_at.trim() : ''
  if (!isoDateTimeSchema.safeParse(createdAt).success) return undefined

  const kind: SpatialArtifactKind =
    typeof r.kind === 'string' && (SPATIAL_ARTIFACT_KINDS as readonly string[]).includes(r.kind)
      ? (r.kind as SpatialArtifactKind)
      : 'unsupported'

  const mime =
    typeof r.mime === 'string' && r.mime.trim() && !hasControlChar(r.mime)
      ? r.mime.trim().slice(0, 160)
      : 'application/octet-stream'

  const contentPath =
    typeof r.content_path === 'string' && r.content_path.startsWith('/v1/artifacts/') && isSafeArtifactApiPath(r.content_path)
      ? r.content_path
      : `/v1/artifacts/${encodeURIComponent(ref)}/content`

  const thumbPath = normalizeArtifactThumbPath(r.thumb_path)
  const dominantHsl = normalizeDominantHsl(r.dominant_hsl)

  const tags = Array.isArray(r.tags)
    ? r.tags
        .map((t) => safeOptText(t, 64))
        .filter((t): t is string => Boolean(t))
        .slice(0, 16)
    : undefined

  const rawExcerpt = typeof r.excerpt === 'string' ? r.excerpt.slice(0, 280) : undefined
  const excerpt = rawExcerpt && !containsHostAbsolutePath(rawExcerpt, false) ? rawExcerpt : undefined

  const url =
    kind === 'web_link' && typeof r.url === 'string' && SAFE_HTTP_URL_RE.test(r.url)
      ? r.url.slice(0, 2048)
      : undefined

  const rowCount =
    typeof r.row_count === 'number' && Number.isInteger(r.row_count) && r.row_count >= 0 ? r.row_count : undefined
  const revision =
    typeof r.revision === 'number' && Number.isInteger(r.revision) && r.revision >= 0 ? r.revision : undefined
  const width = safeOptPosInt(r.width)
  const height = safeOptPosInt(r.height)
  const durationMs = safeOptNonNegNum(r.duration_ms)
  const collection = safeOptText(r.collection, 120)
  const botRef = safeOptText(r.bot_ref, 96)
  const runRef = safeOptText(r.run_ref, 96)
  const teamRef = safeOptText(r.team_ref, 96)
  const threadRef = safeOptText(r.thread_ref, 96)
  const todoRef = safeOptText(r.todo_ref, 96)
  const language = safeOptText(r.language, 48)
  const site = safeOptText(r.site, 120)
  const posterRef = safeOptText(r.poster_ref, 96)

  return {
    artifact_ref: ref,
    agent_uri: agentUri,
    kind,
    title,
    mime,
    size_bytes: safeOptNonNegNum(r.size_bytes) ?? 0,
    created_at: createdAt,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
    ...(dominantHsl ? { dominant_hsl: dominantHsl } : {}),
    sensitivity: r.sensitivity === 'public' ? 'public' : 'private',
    ...(tags && tags.length > 0 ? { tags } : {}),
    ...(collection ? { collection } : {}),
    ...(botRef ? { bot_ref: botRef } : {}),
    ...(runRef ? { run_ref: runRef } : {}),
    ...(teamRef ? { team_ref: teamRef } : {}),
    ...(threadRef ? { thread_ref: threadRef } : {}),
    ...(todoRef ? { todo_ref: todoRef } : {}),
    ...(thumbPath ? { thumb_path: thumbPath } : {}),
    content_path: contentPath,
    ...(revision !== undefined ? { revision } : {}),
    ...normalizeAssetLibraryFields(r),
    ...(excerpt ? { excerpt } : {}),
    ...(language ? { language } : {}),
    ...(rowCount !== undefined ? { row_count: rowCount } : {}),
    ...(site ? { site } : {}),
    ...(url ? { url } : {}),
    ...(posterRef ? { poster_ref: posterRef } : {}),
  }
}

// ---------------------------------------------------------------- 4. Asset Preview Plugin Slots (lares.asset_preview_slot.v1)

export const ASSET_PREVIEW_SLOT_STATES = [
  'installed',
  'enabled',
  'disabled',
  'faulted',
  'blocked',
  'killed',
  'rolled_back',
  'unknown',
] as const
export type AssetPreviewSlotState = (typeof ASSET_PREVIEW_SLOT_STATES)[number]

const utf8ByteLength = (text: string): number => new TextEncoder().encode(text).byteLength

export const assetPreviewSlotRefSchema = z
  .string()
  .regex(ASSET_PREVIEW_SLOT_REF_RE, 'slot_ref must match asset_preview:<plugin_id>:<viewer_id>')

export const assetPreviewEntryHtmlSchema = z
  .string()
  .refine((html) => {
    const bytes = utf8ByteLength(html)
    return bytes > 0 && bytes <= ASSET_PREVIEW_ENTRY_HTML_MAX_BYTES
  }, 'entry_html must be non-empty and at most 256 KiB')
  .refine((html) => !REMOTE_SCRIPT_OR_LINK_RE.test(html), {
    message: 'entry_html must be inline local HTML without remote script/src/href URLs',
  })
  .refine((html) => !ALLOW_SAME_ORIGIN_RE.test(html), {
    message: 'entry_html must not declare allow-same-origin',
  })

export const assetPreviewSlotSchema = z
  .object({
    schema: z.literal(ASSET_PREVIEW_SLOT_SCHEMA).default(ASSET_PREVIEW_SLOT_SCHEMA),
    slot_kind: z.literal('asset_preview').default('asset_preview'),
    slot_ref: assetPreviewSlotRefSchema,
    plugin_id: z.string().regex(SLOT_PART_RE, 'plugin_id must be a safe identifier'),
    viewer_id: z.string().regex(SLOT_PART_RE, 'viewer_id must be a safe identifier'),
    title: safeDisplayTextSchema.max(120),
    mime_types: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(MIME_TYPE_RE, 'mime_type must be an exact type/subtype without wildcards'),
      )
      .max(32)
      .default([]),
    extensions: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(EXTENSION_RE, 'extension must be lowercase alphanumeric without leading dot'),
      )
      .max(32)
      .default([]),
    max_bytes: z
      .number()
      .int()
      .min(ASSET_PREVIEW_SLOT_MIN_BYTES)
      .max(ASSET_PREVIEW_SLOT_MAX_BYTES)
      .default(ASSET_PREVIEW_SLOT_DEFAULT_MAX_BYTES),
    entry_html: assetPreviewEntryHtmlSchema,
    permissions: z
      .array(nonEmptyText.max(64))
      .min(1)
      .max(16)
      .refine((perms) => perms.includes('artifact.read'), {
        message: 'asset preview slot permissions must include artifact.read',
      }),
    tier: z.literal('ui_sandbox'),
    state: z.enum(ASSET_PREVIEW_SLOT_STATES),
    digest_sha256: z
      .string()
      .regex(SHA256_DIGEST_RE, 'digest_sha256 must be a 64-character hex SHA-256 digest')
      .nullable()
      .default(null),
  })
  .superRefine((slot, ctx) => {
    const expectedRef = `asset_preview:${slot.plugin_id}:${slot.viewer_id}`
    if (slot.slot_ref !== expectedRef) {
      ctx.addIssue({
        code: 'custom',
        path: ['slot_ref'],
        message: `slot_ref must equal "${expectedRef}"`,
      })
    }
    if (slot.mime_types.length === 0 && slot.extensions.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['mime_types'],
        message: 'asset preview slot must declare at least one mime_type or extension',
      })
    }
  })

export type AssetPreviewSlot = z.infer<typeof assetPreviewSlotSchema>

export const assetPreviewSlotListSchema = createListEnvelopeSchema(assetPreviewSlotSchema)
export type AssetPreviewSlotList = z.infer<typeof assetPreviewSlotListSchema>

// ---------------------------------------------------------------- 5. Preview Sandbox Frame Protocol (lares.asset_preview_frame.v1)

export const ASSET_PREVIEW_FRAME_TYPES = [
  'ready',
  'host:load_asset',
  'rendered',
  'error',
  'resize',
] as const
export type AssetPreviewFrameType = (typeof ASSET_PREVIEW_FRAME_TYPES)[number]

const frameBaseFields = {
  schema: z.literal(ASSET_PREVIEW_FRAME_SCHEMA),
  slot_ref: assetPreviewSlotRefSchema,
}

const previewFrameReadySchema = z.object({
  ...frameBaseFields,
  type: z.literal('ready'),
  protocol_version: nonEmptyText.max(32).optional(),
  capabilities: z.array(nonEmptyText.max(40)).max(16).optional(),
})

const previewFrameHostLoadAssetSchema = z.object({
  ...frameBaseFields,
  type: z.literal('host:load_asset'),
  payload: z.object({
    title: safeDisplayTextSchema.max(200),
    mime: nonEmptyText.max(160),
    ext: z.string().regex(EXTENSION_RE).optional(),
    byte_length: z.number().int().nonnegative().max(ASSET_PREVIEW_SLOT_MAX_BYTES),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    reduced_motion: z.boolean().optional(),
    theme: z.enum(['light', 'dark']).optional(),
    buffer: z.instanceof(ArrayBuffer).optional(),
    cookie: z.never().optional(),
    token: z.never().optional(),
    owner_ref: z.never().optional(),
    ...forbiddenHostPathFields,
  }),
})

const previewFrameRenderedSchema = z.object({
  ...frameBaseFields,
  type: z.literal('rendered'),
  width: z.number().finite().positive().max(8192).optional(),
  height: z.number().finite().positive().max(8192).optional(),
  duration_ms: z.number().finite().nonnegative().optional(),
  frame_count: nonNegInt.optional(),
  metrics: z.record(z.string(), z.number().finite()).optional(),
})

const previewFrameErrorSchema = z.object({
  ...frameBaseFields,
  type: z.literal('error'),
  code: nonEmptyText.max(64),
  message: safeDisplayTextSchema.max(300),
})

const previewFrameResizeSchema = z.object({
  ...frameBaseFields,
  type: z.literal('resize'),
  width: z.number().finite().positive().max(8192).optional(),
  height: z.number().finite().positive().max(8192),
})

export const assetPreviewFrameEnvelopeSchema = z.discriminatedUnion('type', [
  previewFrameReadySchema,
  previewFrameHostLoadAssetSchema,
  previewFrameRenderedSchema,
  previewFrameErrorSchema,
  previewFrameResizeSchema,
])
export type AssetPreviewFrameEnvelope = z.infer<typeof assetPreviewFrameEnvelopeSchema>

// ---------------------------------------------------------------- 运行时解析器

export function parseResolvedAssetView(raw: unknown): AssetUriParseResult<ResolvedAssetView> {
  return parseWithSchema(resolvedAssetViewSchema, raw)
}

export function parseAssetResolveRequest(raw: unknown): AssetUriParseResult<AssetResolveRequest> {
  return parseWithSchema(assetResolveRequestSchema, raw)
}

export function parseAssetResolveResponse(raw: unknown): AssetUriParseResult<AssetResolveResponse> {
  return parseWithSchema(assetResolveResponseSchema, raw)
}

export function parseSpatialAssetCard(raw: unknown): AssetUriParseResult<SpatialAssetCard> {
  return parseWithSchema(spatialAssetCardSchema, raw)
}

export function parseSpatialAssetIndexResponse(raw: unknown): AssetUriParseResult<SpatialAssetIndexResponse> {
  return parseWithSchema(spatialAssetIndexResponseSchema, raw)
}

export function parseAssetPreviewSlot(raw: unknown): AssetUriParseResult<AssetPreviewSlot> {
  return parseWithSchema(assetPreviewSlotSchema, raw)
}

export function parseAssetPreviewSlotList(raw: unknown): AssetUriParseResult<AssetPreviewSlotList> {
  return parseWithSchema(assetPreviewSlotListSchema, raw)
}

export function parseAssetPreviewFrameEnvelope(raw: unknown): AssetUriParseResult<AssetPreviewFrameEnvelope> {
  return parseWithSchema(assetPreviewFrameEnvelopeSchema, raw)
}
