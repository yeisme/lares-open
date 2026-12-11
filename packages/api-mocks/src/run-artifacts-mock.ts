import {
  type ArtifactItem,
  type AssetPreviewSlotList,
  type AssetResolveResponse,
  type AssistantEvent,
  type DominantHsl,
  type ProductRunItem,
  type ResolvedAssetView,
  type RunStepItem,
  type SpatialArtifactKind,
  type SpatialAssetCard,
  type SpatialIndexQuery,
  type SpatialAssetIndexResponse,
  type StepSummaryItem,
  type UiSnapshot,
  ARTIFACT_KINDS,
  LARES_ASSET_RESOLVE_MAX_BATCH,
  LARES_ASSET_URI_SCHEMA,
  SPATIAL_INDEX_SCHEMA,
  UPLOAD_MIME_KIND,
  containsHostAbsolutePath,
  assetCardTags,
  assetCardTextView,
  formatLaresAssetUri,
  normalizeArtifact,
  normalizeRunStep,
  parseLaresAssetUri,
  sniffUpload,
} from '@pa/contracts'
import { TransportClientError } from '@pa/api-client/errors'
import { spatialRefFilter } from '@pa/api-client/asset-library'
import { MOCK_MEDIA_CATALOG } from './mock-media-catalog'
import {
  LEAD_SCRIPT,
  REPLY_ATTACHMENT_RULES,
  RESEARCH_SCRIPT,
  SEED_ARTS,
  SEED_STEPS,
  type ScriptStep,
} from './run-artifacts-seed'
import { type ArtifactQuery, type ArtifactPage, type RunStepsPage } from '@pa/api-client/run-artifacts'

/**
 * assistant.run_artifacts.v1 的 mock 侧：种子步骤与成果（与控制面种子同形），以及派发 / 派生后的脚本推进。
 * 脚本只推进步骤与成果；走完后由调用方（模拟控制面）把 Run 记为「本次结束」。步骤全部完成不等于 Run 成功，更不等于 Goal 完成。
 */

export const MOCK_STEP_DELAY_MS = 900
export const MOCK_MEDIA_BASE = 'mock-media/'

type Stored = ArtifactItem & { file?: string; objectUrl?: string }

const ACTIVE = new Set(['accepted', 'running', 'waiting_approval'])

function dominantHslForSeed(ref: string, kind: string): DominantHsl {
  let hash = 2166136261
  for (let i = 0; i < ref.length; i++) {
    hash = Math.imul(hash ^ ref.charCodeAt(i), 16777619)
  }
  const u = hash >>> 0
  const baseHue =
    kind === 'image'
      ? 200
      : kind === 'video'
        ? 265
        : kind === 'audio'
          ? 155
          : kind === 'code'
            ? 215
            : kind === 'table'
              ? 135
              : kind === 'model'
                ? 35
                : kind === 'web_link'
                  ? 190
                  : 220
  const hue = (baseHue + (u % 72) - 36 + 360) % 360
  const sat = 28 + ((u >>> 8) % 34)
  const light = 38 + ((u >>> 16) % 24)
  return [hue, sat, light]
}

const STRESS_KINDS: readonly SpatialArtifactKind[] = [
  'image',
  'image',
  'image',
  'video',
  'audio',
  'markdown',
  'code',
  'table',
  'model',
  'web_link',
]

const STRESS_DIMS: readonly [number, number][] = [
  [1600, 900],
  [1200, 900],
  [900, 1200],
  [800, 1280],
  [1024, 1024],
  [1440, 810],
  [720, 1080],
  [1280, 960],
]

const STRESS_TAGS = ['设计', '分镜', '原型', '参考', '归档', '素材'] as const
const STRESS_COLLECTIONS = ['灵感墙', '产品图谱', '品牌视觉', '模型库'] as const
const STRESS_BOTS = ['bot_hermes_steward', 'bot_pinax_archivist', 'bot_team_lead'] as const

function safeErrorUri(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 256 || containsHostAbsolutePath(trimmed, true)) {
    return 'invalid://redacted'
  }
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed.charCodeAt(i)
    if (c <= 0x1f || c === 0x7f) return 'invalid://redacted'
  }
  return trimmed
}

export class MockArtifactLedger {
  private artifacts = new Map<string, Stored>()
  private steps = new Map<string, RunStepItem[]>()
  private scripted = new Map<string, number>()
  private timers = new Set<ReturnType<typeof setTimeout>>()
  private counter = 0
  stepDelayMs = MOCK_STEP_DELAY_MS

  constructor(readonly enabled: boolean, private readonly libraryV2 = false) {}

  private uploads = new Map<string, { digest: string; ref: string }>()
  private sortedCache: Stored[] | null = null

  private invalidateSorted(): void {
    this.sortedCache = null
  }

  dispose(): void {
    for (const a of this.artifacts.values()) if (a.objectUrl && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(a.objectUrl)
    this.uploads.clear()
    this.invalidateSorted()
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
    this.scripted.clear()
  }

  seedSpatialStress10k(count = 10_000): void {
    if (!this.enabled) return
    const baseMs = Date.parse('2026-11-08T02:00:00Z')
    for (let i = 0; i < count; i++) {
      const ref = `art_spatial_${String(i + 1).padStart(5, '0')}`
      if (this.artifacts.has(ref)) continue
      const kind = STRESS_KINDS[i % STRESS_KINDS.length]!
      const [w, h] = STRESS_DIMS[(i * 7 + (i >>> 3)) % STRESS_DIMS.length]!
      const hue = (i * 137.508) % 360
      const sat = 30 + ((i * 29) % 38)
      const light = 36 + ((i * 17) % 28)
      const createdAt = new Date(baseMs - i * 30_000).toISOString()
      const sensitivity: 'public' | 'private' = i % 25 === 0 ? 'private' : 'public'
      const tag = STRESS_TAGS[i % STRESS_TAGS.length]!
      const collection = STRESS_COLLECTIONS[i % STRESS_COLLECTIONS.length]!
      const botRef = STRESS_BOTS[i % STRESS_BOTS.length]!
      const mime =
        kind === 'image'
          ? 'image/png'
          : kind === 'video'
            ? 'video/mp4'
            : kind === 'audio'
              ? 'audio/mpeg'
              : kind === 'markdown'
                ? 'text/markdown'
                : kind === 'code'
                  ? 'text/plain'
                  : kind === 'table'
                    ? 'text/csv'
                    : kind === 'model'
                      ? 'model/gltf-binary'
                      : kind === 'web_link'
                        ? 'text/uri-list'
                        : 'application/octet-stream'
      const item: Stored = {
        schema: 'assistant.artifact.v1',
        artifact_ref: ref,
        kind,
        title: `空间样本 ${String(i + 1).padStart(5, '0')}`,
        mime,
        size_bytes: 12_288 + ((i * 4093) % 2_000_000),
        created_at: createdAt,
        bot_ref: botRef,
        tags: [tag],
        collection,
        revision: 1,
        sensitivity,
        preview: {
          width: w,
          height: h,
          dominant_hsl: [Math.round(hue * 10) / 10, sat, light],
          ...(kind === 'video' || kind === 'audio' ? { duration_ms: 15_000 + (i % 90) * 1000 } : {}),
          ...(kind === 'web_link' ? { site: 'lares.local', url: `https://lares.local/items/${i + 1}` } : {}),
          ...(kind === 'markdown' || kind === 'code' ? { excerpt: `空间资产摘要 #${i + 1}` } : {}),
        },
        content_path: `/v1/artifacts/${ref}/content`,
      }
      this.artifacts.set(ref, item)
    }
    this.invalidateSorted()
  }

  seed(snapshot: UiSnapshot): UiSnapshot {
    this.dispose()
    this.artifacts.clear()
    this.steps.clear()
    if (!this.enabled) return snapshot
    for (const a of SEED_ARTS) {
      const art = a.file ? this.fromFile(a.file, { ref: a.ref, created_at: a.at, title: a.title, sensitivity: a.private ? 'private' : 'public' }) : undefined
      const stored: Stored | undefined =
        art ??
        (a.link
          ? {
              ...normalizeArtifact({
                artifact_ref: a.ref,
                kind: 'web_link',
                title: a.link.title,
                mime: 'text/uri-list',
                created_at: a.at,
                sensitivity: 'public',
                preview: { site: new URL(a.link.url).hostname, url: a.link.url },
              }),
            }
          : undefined)
      if (!stored) continue
      Object.assign(stored, { run_ref: a.run, bot_ref: a.bot, team_ref: a.team, goal_ref: a.goal })
      this.artifacts.set(a.ref, stored)
    }
    for (const [runRef, list] of Object.entries(SEED_STEPS)) {
      if (!snapshot.runs.some((r) => r.ref === runRef)) continue
      const steps = list.map((s, i) =>
        normalizeRunStep({
          step_ref: `step_seed_${runRef}_${i + 1}`,
          run_ref: runRef,
          seq: i + 1,
          kind: s.kind,
          title: s.title,
          status: s.status,
          started_at: s.at,
          ended_at: s.end,
          tool_name: s.tool,
          artifact_refs: (s.art ?? []).filter((r) => this.artifacts.has(r)),
          source: 'hermes',
          detail: s.detail,
          diff: s.diff,
          entries: s.entries,
        }),
      )
      for (const st of steps) for (const r of st.artifact_refs) {
        const art = this.artifacts.get(r)
        if (art) art.step_ref = st.step_ref
      }
      this.steps.set(runRef, steps)
    }
    // 不属于当前场景 Run 的成果去掉 run_ref，避免链到不存在的回放
    for (const a of this.artifacts.values()) if (a.run_ref && !snapshot.runs.some((r) => r.ref === a.run_ref)) delete a.run_ref
    return this.decorate(snapshot)
  }

  hasArtifact(ref: string): boolean {
    return this.artifacts.has(ref)
  }

  libraryItem(ref: string): ArtifactItem | undefined {
    return this.artifacts.get(ref)
  }

  libraryItems(): Iterable<ArtifactItem> {
    return this.artifacts.values()
  }

  updateLibraryItem(item: ArtifactItem): void {
    const stored = this.artifacts.get(item.artifact_ref)
    if (stored) Object.assign(stored, item)
  }

  seedAssetLibrary(): void {
    const at = '2026-11-29T08:00:00.000Z'
    const sample = this.artifacts.get('art_seed_testcard')
    const gradient = this.artifacts.get('art_seed_gradient')
    const fractal = this.artifacts.get('art_seed_fractal')
    const cells = this.artifacts.get('art_seed_cells')
    if (!sample || !gradient || !fractal || !cells) return
    const base = { ...sample, created_at: at, collection: '品牌/海报/定稿', rating: 5 as const, tags: ['海报', '参考'], revision: 1, run_ref: 'run_asset_pile' }
    const dup_group = 'dup_ee17fe1621f84d0c'
    const rows: Stored[] = [
      // Median-cut samples of test-card.png and dawn-gradient.png at 128 × 80.
      { ...base, artifact_ref: 'art_library_poster', title: '品牌海报', dup_group, pile_ref: 'pile_asset_demo', pile_cover: true, pile_order: 0, palette_hsl: [[255, 66.7, 98.4], [254.1, 48.7, 93.1], [255.1, 41.5, 78.4]], palette_weights: [0.75, 0.1875, 0.0625] },
      { ...base, artifact_ref: 'art_library_poster_copy', title: '品牌海报副本', dup_group, pile_ref: 'pile_asset_demo', pile_order: 1, collection: '品牌/海报/草稿', rating: 4, tags: ['海报', '定稿'] },
      { ...base, file: fractal.file, preview: fractal.preview, size_bytes: fractal.size_bytes, artifact_ref: 'art_library_legacy', title: '旧归档草稿', collection: '旧/归档/2024/草稿', tags: ['旧'.repeat(40)] },
      { ...base, file: cells.file, preview: cells.preview, size_bytes: cells.size_bytes, artifact_ref: 'art_library_trash', title: '已移入回收站', trashed_at: at, seen_at: at },
      { ...base, file: cells.file, preview: cells.preview, size_bytes: cells.size_bytes, artifact_ref: 'ast_library_local', title: '本机参考图', collection: '已授权本机目录', run_ref: undefined },
      { ...base, file: gradient.file, preview: gradient.preview, size_bytes: gradient.size_bytes, artifact_ref: 'art_library_private', title: '私密海报', sensitivity: 'private', note: '私密备注', palette_hsl: [[34.5, 65.3, 99.1], [0.3, 55.8, 89.4], [264.6, 50.6, 94.1], [246.9, 36.7, 29.6], [253.2, 48.2, 60.7]], palette_weights: [0.5, 0.25, 0.125, 0.0625, 0.0625] },
    ]
    for (const row of rows) {
      row.content_path = '/v1/artifacts/' + row.artifact_ref + '/content'
      row.preview = { ...row.preview, thumb_path: '/v1/artifacts/' + row.artifact_ref + '/thumb' }
      this.artifacts.set(row.artifact_ref, row)
    }
    this.invalidateSorted()
  }

  /** 给快照补上 artifacts_recent 与每个 Run 的 step_summary（锁屏时遮蔽 private 摘录与波形） */
  decorate(snapshot: UiSnapshot): UiSnapshot {
    if (!this.enabled) return snapshot
    const locked = snapshot.device_locked
    return {
      ...snapshot,
      runs: snapshot.runs.map((r) => {
        const summary = this.summary(r.ref)
        return summary ? { ...r, step_summary: summary } : r
      }),
      artifacts_recent: this.sorted()
        .slice(0, 50)
        .map((a) => this.project(a, locked)),
    }
  }

  listSteps(runRef: string, snapshot: UiSnapshot): RunStepsPage {
    if (!snapshot.runs.some((r) => r.ref === runRef)) {
      throw new TransportClientError({ code: 'not_found' as never, message: 'Run not found.', retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_mock_run_404' })
    }
    const steps = structuredClone(this.steps.get(runRef) ?? [])
    return { runRef, steps, stepSummary: this.summary(runRef) }
  }

  list(q: ArtifactQuery, locked: boolean): ArtifactPage {
    if (q.kind && !(ARTIFACT_KINDS as readonly string[]).includes(q.kind)) {
      throw new TransportClientError({ code: 'invalid_argument', message: `Unknown artifact kind: ${q.kind}.`, retryable: false, recovery: 'inspect_status', correlation_id: 'corr_mock_kind_400' })
    }
    const limit = Math.min(100, Math.max(1, q.limit ?? 50))
    const offset = q.cursor && /^\d+$/.test(q.cursor) ? Number(q.cursor) : 0
    const wantTag = q.tag?.trim().replace(/^#+/, '').toLowerCase()
    const all = this.sorted().filter(
      (a) =>
        (!q.runRef || a.run_ref === q.runRef) &&
        (!q.botRef || a.bot_ref === q.botRef) &&
        (!q.teamRef || a.team_ref === q.teamRef) &&
        (!q.threadRef || a.thread_ref === q.threadRef) &&
        (!q.todoRef || a.todo_ref === q.todoRef) &&
        (!q.collection || a.collection === q.collection) &&
        (!wantTag || (a.tags ?? []).some((t) => t.toLowerCase() === wantTag)) &&
        (!q.kind || a.kind === q.kind),
    )
    return {
      artifacts: all.slice(offset, offset + limit).map((a) => this.project(a, locked)),
      nextCursor: offset + limit < all.length ? String(offset + limit) : null,
    }
  }

  get(ref: string, locked: boolean): ArtifactItem {
    const a = this.artifacts.get(ref)
    if (!a) throw new TransportClientError({ code: 'not_found' as never, message: 'Artifact not found.', retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_mock_art_404' })
    return this.project(a, locked)
  }

  patch(
    ref: string,
    input: { tags?: string[]; collection?: string | null; note?: string | null; todo_ref?: string | null; thread_ref?: string | null },
    expectedRevision: number | undefined,
    locked: boolean,
  ): ArtifactItem {
    if (locked) throw new TransportClientError({ code: 'device_locked', message: 'Device is locked.', retryable: false, recovery: 'unlock_device', correlation_id: 'corr_mock_art_423' })
    const a = this.artifacts.get(ref)
    if (!a) throw new TransportClientError({ code: 'not_found', message: 'Artifact not found.', retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_mock_art_404' })
    const curRev = a.revision ?? 1
    if (expectedRevision !== undefined && expectedRevision !== curRev) {
      throw new TransportClientError({ code: 'revision_conflict', message: 'Artifact revision mismatch.', retryable: true, recovery: 'refresh_snapshot', correlation_id: 'corr_mock_art_412' })
    }
    if (input.tags !== undefined) a.tags = input.tags.map((t) => t.trim().replace(/^#+/, '').slice(0, 24)).filter(Boolean).slice(0, 8)
    if (input.collection !== undefined) a.collection = input.collection?.trim().slice(0, 48) || undefined
    if (input.note !== undefined) a.note = input.note?.trim().slice(0, 400) || undefined
    if (input.todo_ref !== undefined) a.todo_ref = input.todo_ref || undefined
    if (input.thread_ref !== undefined) a.thread_ref = input.thread_ref || undefined
    a.revision = curRev + 1
    this.invalidateSorted()
    return this.project(a, false)
  }

  listSpatialIndex(q: SpatialIndexQuery = {}, locked: boolean): SpatialAssetIndexResponse {
    if (q.kind && !(ARTIFACT_KINDS as readonly string[]).includes(q.kind)) {
      throw new TransportClientError({
        code: 'invalid_argument',
        message: `Unknown artifact kind: ${q.kind}.`,
        retryable: false,
        recovery: 'inspect_status',
        correlation_id: 'corr_mock_spatial_kind_400',
      })
    }
    const limit = Math.min(10_000, Math.max(1, q.limit ?? 2000))
    const offset = q.cursor && /^\d+$/.test(q.cursor) ? Number(q.cursor) : 0
    const wantTag = q.tag?.trim().replace(/^#+/, '').toLowerCase()
    const refs = spatialRefFilter(q.refs)
    const all = this.sorted().filter(
      (a) =>
        (!refs || refs.has(a.artifact_ref)) &&
        (!q.kind || a.kind === q.kind) &&
        (!q.botRef || a.bot_ref === q.botRef) &&
        (!q.collection || a.collection === q.collection) &&
        (!wantTag || (a.tags ?? []).some((t) => t.toLowerCase() === wantTag)),
    )
    const slice = all.slice(offset, offset + limit)
    const items = slice.map((a) => this.spatialCard(a, locked))
    const nextOffset = offset + limit
    const hasMore = nextOffset < all.length
    return {
      schema: SPATIAL_INDEX_SCHEMA,
      items,
      total: all.length,
      cursor: q.cursor ?? null,
      next_cursor: hasMore ? String(nextOffset) : null,
      has_more: hasMore,
      device_locked: locked,
    }
  }

  spatialCard(a: ArtifactItem, locked: boolean): SpatialAssetCard {
    const redacted = locked && a.sensitivity === 'private'
    const hsl = a.preview.dominant_hsl ?? dominantHslForSeed(a.artifact_ref, a.kind)
    const tags = this.libraryV2 ? assetCardTags(a.tags) : a.tags
    const collection = this.libraryV2 ? assetCardTextView(a.collection, 120) : a.collection
    return {
      artifact_ref: a.artifact_ref,
      agent_uri: formatLaresAssetUri(a.artifact_ref),
      kind: a.kind as SpatialArtifactKind,
      title: a.title || a.artifact_ref,
      mime: a.mime,
      size_bytes: a.size_bytes,
      created_at: a.created_at,
      ...(a.preview.width ? { width: a.preview.width } : {}),
      ...(a.preview.height ? { height: a.preview.height } : {}),
      ...(a.preview.duration_ms !== undefined ? { duration_ms: a.preview.duration_ms } : {}),
      dominant_hsl: hsl,
      sensitivity: a.sensitivity,
      ...(tags?.length ? { tags: [...tags] } : {}),
      ...(collection ? { collection } : {}),
      ...(a.bot_ref ? { bot_ref: a.bot_ref } : {}),
      ...(a.run_ref ? { run_ref: a.run_ref } : {}),
      ...(a.team_ref ? { team_ref: a.team_ref } : {}),
      ...(a.thread_ref ? { thread_ref: a.thread_ref } : {}),
      ...(a.todo_ref ? { todo_ref: a.todo_ref } : {}),
      ...(a.preview.thumb_path && (!this.libraryV2 || !redacted) ? { thumb_path: a.preview.thumb_path } : {}),
      content_path: a.content_path,
      ...(a.revision !== undefined ? { revision: a.revision } : {}),
      ...(a.rating ? { rating: a.rating } : {}),
      ...(a.trashed_at ? { trashed_at: a.trashed_at } : {}),
      ...(a.seen_at ? { seen_at: a.seen_at } : {}),
      ...(!redacted && a.palette_hsl ? { palette_hsl: structuredClone(a.palette_hsl) } : {}),
      ...(!redacted && a.palette_weights ? { palette_weights: [...a.palette_weights] } : {}),
      ...(!redacted && a.dup_group ? { dup_group: a.dup_group } : {}),
      ...(a.pile_ref ? { pile_ref: a.pile_ref } : {}),
      ...(a.pile_cover !== undefined ? { pile_cover: a.pile_cover } : {}),
      ...(a.pile_order !== undefined ? { pile_order: a.pile_order } : {}),
      ...(!redacted && a.preview.excerpt ? { excerpt: a.preview.excerpt } : {}),
      ...(a.preview.language ? { language: a.preview.language } : {}),
      ...(a.preview.row_count !== undefined ? { row_count: a.preview.row_count } : {}),
      ...(a.preview.site ? { site: a.preview.site } : {}),
      ...(a.preview.url ? { url: a.preview.url } : {}),
      ...(a.preview.poster_ref ? { poster_ref: a.preview.poster_ref } : {}),
    }
  }

  resolveUris(uris: string[], locked: boolean): AssetResolveResponse {
    const batch = uris.slice(0, LARES_ASSET_RESOLVE_MAX_BATCH)
    const items: ResolvedAssetView[] = batch.map((raw) => {
      const parsed = parseLaresAssetUri(raw)
      if (!parsed.ok) {
        return {
          schema: LARES_ASSET_URI_SCHEMA,
          uri: safeErrorUri(raw),
          status: 'invalid',
          error_code: 'invalid_argument',
          reason: parsed.reason.slice(0, 220),
        }
      }
      const { uri, kind, ref, anchor } = parsed.value
      if (kind !== 'artifact') {
        return {
          schema: LARES_ASSET_URI_SCHEMA,
          uri,
          kind,
          ref,
          ...(anchor ? { anchor } : {}),
          status: 'not_found',
          error_code: 'not_found',
          reason: 'Asset record not found in mock ledger.',
        }
      }
      const art = this.artifacts.get(ref)
      if (!art) {
        return {
          schema: LARES_ASSET_URI_SCHEMA,
          uri,
          kind,
          ref,
          ...(anchor ? { anchor } : {}),
          status: 'not_found',
          error_code: 'not_found',
          reason: 'Artifact not found.',
        }
      }
      if (locked && art.sensitivity === 'private') {
        return {
          schema: LARES_ASSET_URI_SCHEMA,
          uri,
          kind,
          ref,
          ...(anchor ? { anchor } : {}),
          status: 'locked',
          title: art.title || ref,
          artifact_kind: art.kind as SpatialArtifactKind,
          sensitivity: 'private',
          redacted_preview: '设备处于锁屏保护态，解锁后可查看私密资产内容。',
          error_code: 'device_locked',
          reason: 'Device is locked.',
        }
      }
      return {
        schema: LARES_ASSET_URI_SCHEMA,
        uri,
        kind,
        ref,
        ...(anchor ? { anchor } : {}),
        status: 'resolved',
        title: art.title || ref,
        artifact_kind: art.kind as SpatialArtifactKind,
        mime: art.mime,
        size_bytes: art.size_bytes,
        ...(art.preview.width ? { width: art.preview.width } : {}),
        ...(art.preview.height ? { height: art.preview.height } : {}),
        ...(art.preview.duration_ms !== undefined ? { duration_ms: art.preview.duration_ms } : {}),
        dominant_hsl: art.preview.dominant_hsl ?? dominantHslForSeed(art.artifact_ref, art.kind),
        sensitivity: art.sensitivity,
        ...(art.tags?.length ? { tags: [...art.tags] } : {}),
        ...(art.collection ? { collection: art.collection } : {}),
        ...(art.preview.excerpt ? { excerpt: art.preview.excerpt } : {}),
        content_path: art.content_path,
        ...(art.preview.thumb_path ? { thumb_path: art.preview.thumb_path } : {}),
        created_at: art.created_at,
      }
    })
    return {
      schema: LARES_ASSET_URI_SCHEMA,
      items,
      total: items.length,
      device_locked: locked,
    }
  }

  listPreviewSlots(): AssetPreviewSlotList {
    return { items: [], total: 0 }
  }

  /** mock 内容地址：同一批夹具的静态副本；锁屏下 private 成果没有地址 */
  contentUrl(artifact: ArtifactItem, locked: boolean): string | null {
    const a = this.artifacts.get(artifact.artifact_ref)
    if (!a?.file && !a?.objectUrl) return null
    if (locked && a.sensitivity === 'private') return null
    return a.objectUrl ?? `${MOCK_MEDIA_BASE}${a.file}`
  }

  /**
   * 上传（assistant.asset_upload.v1 的 mock 侧）：白名单 → 大小 → 魔数，写成私密成果；
   * 内容地址用 object URL（jsdom 没有时为空，只是没法预览）。同 key 同内容重放返回原成果。
   */
  async upload(input: { file: Blob; mime: string; title?: string; idempotencyKey: string }, maxBytes: number): Promise<{ artifact: Stored; replayed: boolean }> {
    const bad = (code: string, message: string): never => {
      throw new TransportClientError({ code: code as never, message, retryable: false, recovery: 'inspect_status', correlation_id: `corr_mock_upload_${code}` })
    }
    const kind = UPLOAD_MIME_KIND[input.mime]
    if (!kind) bad('unsupported_media_type', '不支持这种文件类型')
    if (input.file.size === 0) bad('invalid_argument', '文件是空的')
    if (input.file.size > maxBytes) bad('artifact_too_large', `文件超过 ${Math.round(maxBytes / 1048576)} MiB 上限`)
    const bytes = new Uint8Array(await input.file.arrayBuffer())
    const reason = sniffUpload(input.mime, bytes)
    if (reason) bad('content_mismatch', reason)
    const title = (input.title?.trim() || `上传的${KIND_WORD[kind] ?? '文件'}`).slice(0, 120)
    let hash = 2166136261
    for (const x of bytes) hash = Math.imul(hash ^ x, 16777619)
    const digest = `${input.mime}|${title}|${bytes.byteLength}|${hash >>> 0}`
    const prior = this.uploads.get(input.idempotencyKey)
    if (prior) {
      if (prior.digest !== digest) bad('idempotency_conflict', '同一个幂等键提交了不同的文件')
      const a = this.artifacts.get(prior.ref)
      if (a) return { artifact: a, replayed: true }
    }
    const art: Stored = {
      ...normalizeArtifact({
        artifact_ref: this.rid('art'),
        kind,
        title,
        mime: input.mime,
        size_bytes: bytes.byteLength,
        created_at: new Date().toISOString(),
        sensitivity: 'private',
        preview: previewOf(input.mime, bytes),
      }),
      ...(typeof URL.createObjectURL === 'function' ? { objectUrl: URL.createObjectURL(new Blob([bytes], { type: input.mime })) } : {}),
    }
    art.content_path = `/v1/artifacts/${art.artifact_ref}/content`
    this.artifacts.set(art.artifact_ref, art)
    this.invalidateSorted()
    this.uploads.set(input.idempotencyKey, { digest, ref: art.artifact_ref })
    return { artifact: art, replayed: false }
  }

  title(ref: string): string | undefined {
    return this.artifacts.get(ref)?.title
  }

  kindOf(ref: string): string | undefined {
    return this.artifacts.get(ref)?.kind
  }

  /** 回复附件：与控制面同一组关键词规则 */
  attachmentFor(text: string, link: { bot_ref?: string; team_ref?: string }): string | undefined {
    if (!this.enabled) return undefined
    const file = REPLY_ATTACHMENT_RULES.find(([re]) => re.test(text))?.[1]
    if (!file) return undefined
    const art = this.fromFile(file, {})
    if (!art) return undefined
    Object.assign(art, link)
    this.artifacts.set(art.artifact_ref, art)
    this.invalidateSorted()
    return art.artifact_ref
  }

  /**
   * 派发 / 派生后的脚本推进：每步 stepDelayMs，途中产出成果并推事件。
   * getRun 每次取最新快照里的 Run；Run 不在活动状态就把运行中的步骤记为 skipped 并停下。
   */
  startScript(
    run: ProductRunItem,
    getRun: () => ProductRunItem | undefined,
    botOf: (run: ProductRunItem) => string | undefined,
    emit: (event: AssistantEvent) => void,
    onEnd?: (run: ProductRunItem, produced: string[]) => void,
  ): void {
    if (!this.enabled || this.scripted.has(run.ref)) return
    const produced: string[] = []
    const script = run.role === 'researcher' ? RESEARCH_SCRIPT : LEAD_SCRIPT
    this.scripted.set(run.ref, script.length)
    const advance = (i: number) => {
      const live = getRun()
      if (!live || !ACTIVE.has(live.status)) return this.halt(run.ref, live ?? run, emit)
      const spec = script[i]
      const step = this.startStep(live, spec, emit)
      const timer = setTimeout(() => {
        this.timers.delete(timer)
        const cur = getRun()
        if (!cur || !ACTIVE.has(cur.status)) return this.halt(run.ref, cur ?? run, emit)
        const bot_ref = botOf(cur)
        for (const file of spec.produce ?? []) {
          const art = this.fromFile(file, {})
          if (!art) continue
          Object.assign(art, { run_ref: cur.ref, step_ref: step.step_ref, goal_ref: cur.goal_ref, bot_ref, team_ref: cur.team_ref })
          this.artifacts.set(art.artifact_ref, art)
          this.invalidateSorted()
          step.artifact_refs.push(art.artifact_ref)
          produced.push(art.artifact_ref)
          emit(this.event('artifact.created', art.artifact_ref, cur, { kind: art.kind, title: art.title, run_ref: cur.ref, step_ref: step.step_ref }))
        }
        if (spec.link) {
          const art: Stored = normalizeArtifact({
            artifact_ref: this.rid('art'),
            kind: 'web_link',
            title: spec.link.title,
            mime: 'text/uri-list',
            created_at: new Date().toISOString(),
            sensitivity: 'public',
            preview: { site: new URL(spec.link.url).hostname, url: spec.link.url },
            run_ref: cur.ref,
            step_ref: step.step_ref,
            goal_ref: cur.goal_ref,
            team_ref: cur.team_ref,
          })
          this.artifacts.set(art.artifact_ref, art)
          this.invalidateSorted()
          step.artifact_refs.push(art.artifact_ref)
          produced.push(art.artifact_ref)
          emit(this.event('artifact.created', art.artifact_ref, cur, { kind: art.kind, title: art.title, run_ref: cur.ref, step_ref: step.step_ref }))
        }
        this.finishStep(cur, step, 'done', emit)
        if (i + 1 < script.length) advance(i + 1)
        else {
          this.scripted.delete(run.ref)
          onEnd?.(cur, produced)
        }
      }, Math.round(this.stepDelayMs * (0.8 + ((i * 37 + run.ref.length) % 12) / 10)))
      this.timers.add(timer)
    }
    advance(0)
  }

  /** Run 被停止等离开活动状态：运行中的步骤记为 skipped */
  halt(runRef: string, run: ProductRunItem, emit: (event: AssistantEvent) => void): void {
    this.scripted.delete(runRef)
    for (const s of this.steps.get(runRef) ?? []) if (s.status === 'running') this.finishStep(run, s, 'skipped', emit)
  }

  private summary(runRef: string): StepSummaryItem | undefined {
    const steps = this.steps.get(runRef)
    if (!steps?.length) return undefined
    const current = [...steps].reverse().find((s) => s.status === 'running') ?? steps[steps.length - 1]
    const total = this.scripted.get(runRef)
    return {
      current_kind: current.kind,
      current_title: current.title,
      done: steps.filter((s) => s.status === 'done').length,
      ...(total ? { total } : {}),
      source: current.source,
    }
  }

  private startStep(run: ProductRunItem, spec: ScriptStep, emit: (event: AssistantEvent) => void): RunStepItem {
    const list = this.steps.get(run.ref) ?? []
    this.steps.set(run.ref, list)
    const step = normalizeRunStep({
      step_ref: this.rid('step'),
      run_ref: run.ref,
      seq: list.length + 1,
      kind: spec.kind,
      title: spec.title,
      status: 'running',
      started_at: new Date().toISOString(),
      tool_name: spec.tool,
      artifact_refs: [],
      source: 'hermes',
    })
    list.push(step)
    emit(this.event('run.step_started', run.ref, run, this.stepData(step)))
    return step
  }

  private finishStep(run: ProductRunItem, step: RunStepItem, status: 'done' | 'skipped', emit: (event: AssistantEvent) => void) {
    if (step.status !== 'running') return
    step.status = status
    step.ended_at = new Date().toISOString()
    emit(this.event('run.step_finished', run.ref, run, this.stepData(step)))
  }

  private stepData(step: RunStepItem) {
    return { step_ref: step.step_ref, seq: step.seq, kind: step.kind, status: step.status, title: step.title }
  }

  private event(type: string, aggregate: string, run: ProductRunItem, data: Record<string, unknown>): AssistantEvent {
    const n = ++this.counter
    return {
      schema: 'assistant.event.v1',
      event_id: `evt_art_${n}_${Date.now().toString(36)}`,
      event_type: type,
      aggregate_ref: aggregate,
      aggregate_revision: run.revision,
      source: type.startsWith('run.step_') ? 'hermes' : 'product',
      occurred_at: new Date().toISOString(),
      cursor: `cur_art_${n}`,
      correlation: {
        run_ref: run.ref,
        goal_ref: run.goal_ref,
        ...(run.team_ref ? { team_ref: run.team_ref } : {}),
        ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
      },
      data,
    }
  }

  private fromFile(file: string, o: { ref?: string; created_at?: string; title?: string; sensitivity?: 'public' | 'private' }): Stored | undefined {
    const entry = MOCK_MEDIA_CATALOG.find((e) => e.file === file)
    if (!entry) return undefined
    const ref = o.ref ?? this.rid('art')
    return {
      ...normalizeArtifact({
        artifact_ref: ref,
        kind: entry.kind,
        title: o.title ?? entry.title,
        mime: entry.mime,
        size_bytes: entry.size_bytes,
        created_at: o.created_at ?? new Date().toISOString(),
        sensitivity: o.sensitivity ?? 'public',
        preview: {
          ...entry.preview,
          dominant_hsl: dominantHslForSeed(ref, entry.kind),
        },
      }),
      file,
    }
  }

  private project(a: Stored, locked: boolean): ArtifactItem {
    const { file: _file, ...rest } = a
    const out = structuredClone(rest)
    for (const k of Object.keys(out) as (keyof ArtifactItem)[]) if (out[k] === undefined) delete out[k]
    if (locked && out.sensitivity === 'private') {
      delete out.preview.excerpt
      delete out.preview.peaks
      if (this.libraryV2) {
        delete out.preview.thumb_path
        delete out.note
        delete out.palette_hsl
        delete out.palette_weights
        delete out.dup_group
      }
    }
    return out
  }

  private sorted(): Stored[] {
    if (!this.sortedCache) {
      this.sortedCache = [...this.artifacts.values()].sort((a, b) =>
        a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : a.artifact_ref < b.artifact_ref ? 1 : -1,
      )
    }
    return this.sortedCache
  }

  private rid(prefix: string) {
    return `${prefix}_mock_${(++this.counter).toString(36)}${Date.now().toString(36)}`
  }
}

const KIND_WORD: Record<string, string> = { model: '模型', image: '图片', audio: '音频', video: '视频', markdown: '文档', document: '文本', table: '表格' }

function previewOf(mime: string, b: Uint8Array): Record<string, unknown> {
  const u32be = (at: number) => new DataView(b.buffer, b.byteOffset).getUint32(at, false)
  if (mime === 'image/png' && b.byteLength >= 24) return { width: u32be(16), height: u32be(20) }
  if (mime === 'image/gif' && b.byteLength >= 10) return { width: b[6] | (b[7] << 8), height: b[8] | (b[9] << 8) }
  if (mime.startsWith('text/')) {
    const text = new TextDecoder().decode(b)
    if (mime === 'text/csv') return { excerpt: text.slice(0, 200).replace(/\s+/g, ' ').trim(), row_count: Math.max(0, text.trim().split(/\r?\n/).length - 1) }
    return { excerpt: text.slice(0, 200).replace(/\s+/g, ' ').trim() }
  }
  return {}
}
