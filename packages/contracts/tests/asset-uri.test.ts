import { describe, expect, test } from 'bun:test'
import {
  ARTIFACT_KINDS,
  ASSET_PREVIEW_FRAME_SCHEMA,
  ASSET_PREVIEW_SLOT_DEFAULT_MAX_BYTES,
  ASSET_PREVIEW_SLOT_MAX_BYTES,
  ASSET_PREVIEW_SLOT_MIN_BYTES,
  ASSET_PREVIEW_SLOT_SCHEMA,
  LARES_ASSET_URI_MAX_EXTRACT,
  LARES_ASSET_URI_PREFIX,
  LARES_ASSET_URI_SCHEMA,
  SPATIAL_ASSET_API,
  SPATIAL_ARTIFACT_KINDS,
  SPATIAL_CANVAS_CAPABILITY_FLAGS,
  SPATIAL_INDEX_SCHEMA,
  assetPreviewFrameEnvelopeSchema,
  assetPreviewSlotListSchema,
  assetPreviewSlotSchema,
  assetResolveRequestSchema,
  assetResolveResponseSchema,
  containsHostAbsolutePath,
  extractLaresAssetUris,
  formatLaresAssetMarkdownLink,
  formatLaresAssetUri,
  hasForbiddenHostPathDeep,
  isLaresAssetUri,
  normalizeArtifact,
  normalizeArtifactThumbPath,
  normalizeCapabilities,
  normalizeDominantHsl,
  normalizeSpatialAssetCard,
  parseAssetPreviewFrameEnvelope,
  parseAssetPreviewSlot,
  parseAssetResolveRequest,
  parseAssetResolveResponse,
  parseLaresAssetUri,
  parseResolvedAssetView,
  parseSpatialAssetCard,
  parseSpatialAssetIndexResponse,
  resolvedAssetViewSchema,
  spatialAssetCardSchema,
  spatialAssetIndexResponseSchema,
} from '../src/index'

const NOW = '2026-11-28T05:00:00Z'
const SAMPLE_SHA256 = 'a'.repeat(64)

const sampleSpatialCard = () => ({
  artifact_ref: 'art_hero_01',
  agent_uri: 'lares://asset/art_hero_01',
  kind: 'image' as const,
  title: 'Landing Hero Wireframe',
  mime: 'image/png',
  size_bytes: 245_760,
  created_at: NOW,
  width: 1920,
  height: 1080,
  dominant_hsl: [215, 42, 34] as [number, number, number],
  sensitivity: 'public' as const,
  tags: ['design', 'wireframe'],
  collection: 'spatial-canvas',
  bot_ref: 'bot_design',
  run_ref: 'run_42',
  thumb_path: '/v1/artifacts/art_hero_01/thumb?w=320',
  content_path: '/v1/artifacts/art_hero_01/content',
  revision: 2,
})

const samplePreviewSlot = () => ({
  schema: ASSET_PREVIEW_SLOT_SCHEMA,
  slot_kind: 'asset_preview' as const,
  slot_ref: 'asset_preview:lares.motion-viewers:lottie',
  plugin_id: 'lares.motion-viewers',
  viewer_id: 'lottie',
  title: 'Lottie Sandbox Viewer',
  mime_types: ['application/json', 'application/zip'],
  extensions: ['lottie'],
  max_bytes: ASSET_PREVIEW_SLOT_DEFAULT_MAX_BYTES,
  entry_html: '<!doctype html><html><body><canvas id="stage"></canvas><script>parent.postMessage({type:"ready"},"*")</script></body></html>',
  permissions: ['artifact.read'],
  tier: 'ui_sandbox' as const,
  state: 'enabled' as const,
  digest_sha256: SAMPLE_SHA256,
})

describe('lares-spatial-asset-canvas-v1 contracts (asset-uri, spatial-index, preview-slots)', () => {
  test('schema constants, capability flags, API routes, and artifact kinds stay frozen and aligned', () => {
    expect(LARES_ASSET_URI_SCHEMA).toBe('lares.asset_uri.v1')
    expect(SPATIAL_INDEX_SCHEMA).toBe('lares.spatial_index.v1')
    expect(ASSET_PREVIEW_SLOT_SCHEMA).toBe('lares.asset_preview_slot.v1')
    expect(ASSET_PREVIEW_FRAME_SCHEMA).toBe('lares.asset_preview_frame.v1')
    expect(LARES_ASSET_URI_PREFIX).toBe('lares://asset/')
    expect(SPATIAL_CANVAS_CAPABILITY_FLAGS).toEqual([
      'spatial_canvas_v1',
      'agent_asset_uri_v1',
      'asset_preview_plugins_v1',
    ])
    expect(SPATIAL_ASSET_API.spatialIndex).toBe('GET /v1/artifacts/spatial-index')
    expect(SPATIAL_ASSET_API.thumbnail).toBe('GET /v1/artifacts/:ref/thumb')
    expect(SPATIAL_ASSET_API.resolve).toBe('POST /v1/assets/resolve')
    expect(SPATIAL_ASSET_API.previewSlots).toBe('GET /v1/asset-preview-slots')
    expect(SPATIAL_ARTIFACT_KINDS).toEqual([...ARTIFACT_KINDS, 'unsupported'])
  })

  test('parseLaresAssetUri accepts valid art_* and ast_* URIs with optional safe anchors', () => {
    const art = parseLaresAssetUri('lares://asset/art_demo_01')
    expect(art.ok).toBe(true)
    if (art.ok) {
      expect(art.value).toEqual({
        schema: LARES_ASSET_URI_SCHEMA,
        uri: 'lares://asset/art_demo_01',
        kind: 'artifact',
        ref: 'art_demo_01',
        asset_ref: 'art_demo_01',
      })
    }

    const ast = parseLaresAssetUri('lares://asset/ast_file_1234567890abcdef')
    expect(ast.ok).toBe(true)
    if (ast.ok) {
      expect(ast.value.kind).toBe('asset_record')
      expect(ast.value.ref).toBe('ast_file_1234567890abcdef')
    }

    const anchors = [
      { uri: 'lares://asset/art_doc_99#page=3', anchor: 'page=3', key: 'page', value: '3' },
      { uri: 'lares://asset/art_vid_99#t=12.5', anchor: 't=12.5', key: 't', value: '12.5' },
      { uri: 'lares://asset/art_code_99#line=42', anchor: 'line=42', key: 'line', value: '42' },
      { uri: 'lares://asset/art_riv_99#slot=main_stage.v1', anchor: 'slot=main_stage.v1', key: 'slot', value: 'main_stage.v1' },
    ] as const
    for (const tc of anchors) {
      const parsed = parseLaresAssetUri(tc.uri)
      expect(parsed.ok).toBe(true)
      if (parsed.ok) {
        expect(parsed.value.anchor).toBe(tc.anchor)
        expect(parsed.value.anchor_key).toBe(tc.key)
        expect(parsed.value.anchor_value).toBe(tc.value)
      }
      expect(isLaresAssetUri(tc.uri)).toBe(true)
    }

    // Boundary lengths: min 3 chars after prefix, max 80 chars after prefix
    expect(parseLaresAssetUri(`lares://asset/art_${'a'.repeat(3)}`).ok).toBe(true)
    expect(parseLaresAssetUri(`lares://asset/art_${'a'.repeat(80)}`).ok).toBe(true)
    expect(parseLaresAssetUri(`lares://asset/art_${'a'.repeat(2)}`).ok).toBe(false)
    expect(parseLaresAssetUri(`lares://asset/art_${'a'.repeat(81)}`).ok).toBe(false)
  })

  test('parseLaresAssetUri strictly rejects host paths, traversal, slashes, encoded separators, control chars, and sensitive patterns', () => {
    const rejectedInputs: unknown[] = [
      '',
      null,
      undefined,
      123,
      'art_demo_01',
      'https://example.com/art_demo_01',
      'file:///Users/yeisme/secret.png',
      '/Users/yeisme/workspace/lares/README.md',
      '~/Documents/notes.md',
      'C:\\Users\\yeisme\\secret.txt',
      '\\\\fileserver\\share\\doc.pdf',
      'lares://asset/',
      'lares://asset/other_12345',
      'lares://asset//Users/yeisme/secret',
      'lares://asset/art_demo_01/extra',
      'lares://asset/art_demo_01/../secret',
      'lares://asset/art_demo_01\\secret',
      'lares://asset/art_demo_01%2f..%2fetc',
      'lares://asset/art_demo_01%2Fsecret',
      'lares://asset/art_demo_01%5csecret',
      'lares://asset/art_demo_01?download=1',
      'lares://asset/art_demo_01\n',
      'lares://asset/art_demo_01\u0000',
      ' lares://asset/art_demo_01 ',
      'lares://asset/.env',
      'lares://asset/.ssh/id_rsa',
      'lares://asset/cert.pem',
      'lares://asset/private.key',
      'lares://asset/art_demo_01#unknown=1',
      'lares://asset/art_demo_01#slot=..',
      'lares://asset/art_demo_01#slot=.env',
      'lares://asset/art_demo_01#slot=.env.local',
      'lares://asset/art_demo_01#slot=server.pem',
      'lares://asset/art_demo_01#slot=server.pem.',
      'lares://asset/art_demo_01#slot=priv.key',
      'lares://asset/art_demo_01#slot=priv.key.',
      'lares://asset/art_demo_01#slot=id_rsa',
      'lares://asset/art_demo_01#slot=id_ed25519',
      'lares://asset/art_demo_01#page=1/2',
    ]

    for (const input of rejectedInputs) {
      const res = parseLaresAssetUri(input)
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.code).toBe('invalid_argument')
      }
      expect(isLaresAssetUri(input)).toBe(false)
    }
  })

  test('formatLaresAssetUri and formatLaresAssetMarkdownLink enforce safe formatting and reject unsafe inputs', () => {
    expect(formatLaresAssetUri('art_demo_01')).toBe('lares://asset/art_demo_01')
    expect(formatLaresAssetUri('ast_hub_9988', 'page=4')).toBe('lares://asset/ast_hub_9988#page=4')
    expect(formatLaresAssetUri('art_demo_01', '#t=9.5')).toBe('lares://asset/art_demo_01#t=9.5')
    expect(formatLaresAssetUri('art_demo_01', { key: 'line', value: 42 })).toBe('lares://asset/art_demo_01#line=42')

    expect(() => formatLaresAssetUri('/Users/yeisme/a.png')).toThrow('invalid_argument')
    expect(() => formatLaresAssetUri('art_01')).toThrow('invalid_argument')
    expect(() => formatLaresAssetUri('art_demo_01', 'slot=.env')).toThrow('invalid_argument')
    expect(() => formatLaresAssetUri('art_demo_01', 'badkey=1')).toThrow('invalid_argument')

    expect(formatLaresAssetMarkdownLink('art_demo_01', 'Architecture [v1] (draft)')).toBe(
      '[Architecture \\[v1\\] \\(draft\\)](lares://asset/art_demo_01)',
    )
    // Title containing a host absolute path or sensitive pattern falls back safely to opaque ref
    expect(formatLaresAssetMarkdownLink('art_demo_01', '/Users/yeisme/secret.png')).toBe(
      '[art_demo_01](lares://asset/art_demo_01)',
    )
    expect(formatLaresAssetMarkdownLink('art_demo_01', '.env.local')).toBe(
      '[art_demo_01](lares://asset/art_demo_01)',
    )
  })

  test('extractLaresAssetUris deduplicates, ignores malicious traversal tokens, and enforces max 32 cap', () => {
    const prose = [
      'Check lares://asset/art_alpha_01 and duplicate lares://asset/art_alpha_01.',
      'See [Design Spec](lares://asset/art_spec_02#page=3) plus lares://asset/ast_node_0001.',
      'Ignore attack lares://asset/art_attack_99/../.env and lares://asset/art_attack_98%2fetc.',
      'Ignore invalid anchor lares://asset/art_attack_97#slot=server.pem.',
      'Trailing punctuation: lares://asset/art_gamma_03.',
    ].join('\n')

    const extracted = extractLaresAssetUris(prose)
    expect(extracted.map((item) => item.uri)).toEqual([
      'lares://asset/art_alpha_01',
      'lares://asset/art_spec_02#page=3',
      'lares://asset/ast_node_0001',
      'lares://asset/art_gamma_03',
    ])

    // Cap at 32 unique URIs even when input contains 40 unique URIs
    const manyText = Array.from({ length: 40 }, (_, i) => `lares://asset/art_item_${String(i).padStart(3, '0')}`).join('\n')
    const capped = extractLaresAssetUris(manyText)
    expect(capped).toHaveLength(LARES_ASSET_URI_MAX_EXTRACT)
    expect(capped[0]?.ref).toBe('art_item_000')
    expect(capped[31]?.ref).toBe('art_item_031')
  })

  test('resolvedAssetViewSchema and resolve request/response enforce statuses and zero host path leakage', () => {
    const reqOk = parseAssetResolveRequest({
      uris: ['lares://asset/art_hero_01', 'lares://asset/ast_file_001'],
      include_excerpt: true,
    })
    expect(reqOk.ok).toBe(true)

    // Batch limit 32 and min 1
    expect(assetResolveRequestSchema.safeParse({ uris: [] }).success).toBe(false)
    expect(
      assetResolveRequestSchema.safeParse({
        uris: Array.from({ length: 33 }, (_, i) => `lares://asset/art_${String(i).padStart(4, '0')}`),
      }).success,
    ).toBe(false)

    // Valid statuses
    const resolvedView = parseResolvedAssetView({
      schema: LARES_ASSET_URI_SCHEMA,
      uri: 'lares://asset/art_hero_01',
      status: 'resolved',
      kind: 'artifact',
      ref: 'art_hero_01',
      title: 'Landing Hero',
      artifact_kind: 'image',
      mime: 'image/png',
      size_bytes: 10240,
      width: 1200,
      height: 800,
      dominant_hsl: [200, 50, 40],
      sensitivity: 'public',
      thumb_path: '/v1/artifacts/art_hero_01/thumb',
      content_path: '/v1/artifacts/art_hero_01/content',
      created_at: NOW,
    })
    expect(resolvedView.ok).toBe(true)

    const lockedView = parseResolvedAssetView({
      schema: LARES_ASSET_URI_SCHEMA,
      uri: 'lares://asset/art_private_01',
      status: 'locked',
      kind: 'artifact',
      ref: 'art_private_01',
      redacted_preview: '受保护资产（锁屏已遮蔽）',
      sensitivity: 'private',
      error_code: 'device_locked',
    })
    expect(lockedView.ok).toBe(true)

    // Locked asset MUST NOT expose excerpt
    const lockedWithExcerpt = parseResolvedAssetView({
      schema: LARES_ASSET_URI_SCHEMA,
      uri: 'lares://asset/art_private_01',
      status: 'locked',
      excerpt: 'leaked body',
    })
    expect(lockedWithExcerpt.ok).toBe(false)

    // Other statuses: not_found, sensitive_blocked, invalid
    for (const status of ['not_found', 'sensitive_blocked', 'invalid'] as const) {
      expect(
        resolvedAssetViewSchema.safeParse({
          uri: status === 'invalid' ? '[redacted_invalid_uri]' : 'lares://asset/art_missing_01',
          status,
        }).success,
      ).toBe(true)
    }

    // Host paths in any field or forbidden key MUST be rejected
    expect(
      resolvedAssetViewSchema.safeParse({
        uri: 'lares://asset/art_hero_01',
        status: 'resolved',
        kind: 'artifact',
        ref: 'art_hero_01',
        title: '/Users/yeisme/secret.png',
      }).success,
    ).toBe(false)

    expect(
      resolvedAssetViewSchema.safeParse({
        uri: 'lares://asset/art_hero_01',
        status: 'resolved',
        kind: 'artifact',
        ref: 'art_hero_01',
        summary: 'Saved under C:\\Users\\yeisme\\secret.png',
      }).success,
    ).toBe(false)

    expect(
      resolvedAssetViewSchema.safeParse({
        uri: 'lares://asset/art_hero_01',
        status: 'resolved',
        kind: 'artifact',
        ref: 'art_hero_01',
        opaque_ref: '/Users/yeisme/repo',
      }).success,
    ).toBe(false)

    expect(
      resolvedAssetViewSchema.safeParse({
        uri: 'lares://asset/art_hero_01',
        status: 'resolved',
        kind: 'artifact',
        ref: 'art_hero_01',
        host_path: '/Users/yeisme/secret.png',
      }).success,
    ).toBe(false)

    expect(
      resolvedAssetViewSchema.safeParse({
        uri: 'lares://asset/art_hero_01',
        status: 'resolved',
        kind: 'artifact',
        ref: 'art_hero_01',
        rootPath: '/Users/yeisme',
      }).success,
    ).toBe(false)

    expect(containsHostAbsolutePath('/Users/yeisme/docs/a.md')).toBe(true)
    expect(containsHostAbsolutePath('C:\\Users\\alice\\a.md')).toBe(true)
    expect(containsHostAbsolutePath('~/Desktop/a.png')).toBe(true)
    expect(containsHostAbsolutePath('file:///etc/passwd')).toBe(true)
    expect(containsHostAbsolutePath('Landing Hero Wireframe')).toBe(false)
    expect(hasForbiddenHostPathDeep({ nested: { rootPath: '/Users/a' } })).toBe(true)
    expect(hasForbiddenHostPathDeep({ content_path: '/v1/artifacts/art_001/content', title: 'Safe' })).toBe(false)

    const resp = parseAssetResolveResponse({
      schema: LARES_ASSET_URI_SCHEMA,
      items: [
        {
          uri: 'lares://asset/art_hero_01',
          status: 'resolved',
          kind: 'artifact',
          ref: 'art_hero_01',
          title: 'Safe',
        },
      ],
      total: 1,
      device_locked: false,
    })
    expect(resp.ok).toBe(true)
    expect(assetResolveResponseSchema.safeParse({ items: [], total: -1 }).success).toBe(false)
  })

  test('spatialAssetCardSchema, spatialAssetIndexResponseSchema, and normalizeSpatialAssetCard validate and normalize safely', () => {
    const validCard = parseSpatialAssetCard(sampleSpatialCard())
    expect(validCard.ok).toBe(true)

    const indexResp = parseSpatialAssetIndexResponse({
      schema: SPATIAL_INDEX_SCHEMA,
      items: [sampleSpatialCard()],
      total: 1,
      next_cursor: 'cur_2',
      has_more: true,
      device_locked: false,
    })
    expect(indexResp.ok).toBe(true)
    expect(spatialAssetIndexResponseSchema.safeParse([sampleSpatialCard()]).success).toBe(false)

    // Rejects bad thumb_path, bad dominant_hsl, or host_path leakage
    expect(
      spatialAssetCardSchema.safeParse({ ...sampleSpatialCard(), thumb_path: '/etc/passwd' }).success,
    ).toBe(false)
    expect(
      spatialAssetCardSchema.safeParse({ ...sampleSpatialCard(), thumb_path: '/v1/artifacts/../secret/thumb' }).success,
    ).toBe(false)
    expect(
      spatialAssetCardSchema.safeParse({ ...sampleSpatialCard(), dominant_hsl: [361, 50, 50] }).success,
    ).toBe(false)
    expect(
      spatialAssetCardSchema.safeParse({ ...sampleSpatialCard(), host_path: '/Users/yeisme/x.png' }).success,
    ).toBe(false)

    // normalizeSpatialAssetCard derives agent_uri, maps unknown kind/sensitivity fail-closed, drops invalid thumb/hsl
    const normalized = normalizeSpatialAssetCard({
      artifact_ref: 'art_norm_01',
      kind: 'future_3d_format',
      title: 'Normalized Asset',
      mime: 'application/octet-stream',
      size_bytes: 512,
      created_at: NOW,
      sensitivity: 'mystery_level',
      dominant_hsl: [420, 50, 50],
      thumb_path: 'https://evil.example/thumb.png',
      content_path: '/etc/shadow',
      tags: ['ok-tag', '/Users/yeisme/bad-tag'],
    })
    expect(normalized).toBeDefined()
    expect(normalized?.agent_uri).toBe('lares://asset/art_norm_01')
    expect(normalized?.kind).toBe('unsupported')
    expect(normalized?.sensitivity).toBe('private')
    expect(normalized?.dominant_hsl).toBeUndefined()
    expect(normalized?.thumb_path).toBeUndefined()
    expect(normalized?.content_path).toBe('/v1/artifacts/art_norm_01/content')
    expect(normalized?.tags).toEqual(['ok-tag'])

    // normalizeSpatialAssetCard rejects forbidden host_path key or mismatched agent_uri
    expect(
      normalizeSpatialAssetCard({ ...sampleSpatialCard(), host_path: '/Users/yeisme/a.png' }),
    ).toBeUndefined()
    expect(
      normalizeSpatialAssetCard({ ...sampleSpatialCard(), agent_uri: 'lares://asset/art_other_99' }),
    ).toBeUndefined()
  })

  test('assetPreviewSlotSchema and assetPreviewFrameEnvelopeSchema enforce ui_sandbox security invariants', () => {
    const slot = parseAssetPreviewSlot(samplePreviewSlot())
    expect(slot.ok).toBe(true)
    if (slot.ok) {
      expect(slot.value.max_bytes).toBe(ASSET_PREVIEW_SLOT_DEFAULT_MAX_BYTES)
    }

    // Default max_bytes when omitted
    const { max_bytes: _omitted, ...withoutMax } = samplePreviewSlot()
    const withDefault = parseAssetPreviewSlot(withoutMax)
    expect(withDefault.ok).toBe(true)
    if (withDefault.ok) {
      expect(withDefault.value.max_bytes).toBe(ASSET_PREVIEW_SLOT_DEFAULT_MAX_BYTES)
    }

    // List envelope
    expect(assetPreviewSlotListSchema.safeParse({ items: [samplePreviewSlot()], total: 1 }).success).toBe(true)
    expect(assetPreviewSlotListSchema.safeParse([samplePreviewSlot()]).success).toBe(false)

    // Rejects mismatched slot_ref, non-ui_sandbox tier, missing artifact.read, wildcards, remote script, size bounds
    expect(
      assetPreviewSlotSchema.safeParse({ ...samplePreviewSlot(), slot_ref: 'asset_preview:wrong:id' }).success,
    ).toBe(false)
    expect(
      assetPreviewSlotSchema.safeParse({ ...samplePreviewSlot(), tier: 'declarative' }).success,
    ).toBe(false)
    expect(
      assetPreviewSlotSchema.safeParse({ ...samplePreviewSlot(), permissions: ['event.read'] }).success,
    ).toBe(false)
    expect(
      assetPreviewSlotSchema.safeParse({ ...samplePreviewSlot(), mime_types: ['*/*'], extensions: [] }).success,
    ).toBe(false)
    expect(
      assetPreviewSlotSchema.safeParse({ ...samplePreviewSlot(), mime_types: [], extensions: [] }).success,
    ).toBe(false)
    expect(
      assetPreviewSlotSchema.safeParse({ ...samplePreviewSlot(), max_bytes: ASSET_PREVIEW_SLOT_MIN_BYTES - 1 }).success,
    ).toBe(false)
    expect(
      assetPreviewSlotSchema.safeParse({ ...samplePreviewSlot(), max_bytes: ASSET_PREVIEW_SLOT_MAX_BYTES + 1 }).success,
    ).toBe(false)
    expect(
      assetPreviewSlotSchema.safeParse({
        ...samplePreviewSlot(),
        entry_html: '<script src="https://cdn.example.com/lottie.min.js"></script>',
      }).success,
    ).toBe(false)
    expect(
      assetPreviewSlotSchema.safeParse({
        ...samplePreviewSlot(),
        entry_html: '<iframe sandbox="allow-scripts allow-same-origin"></iframe>',
      }).success,
    ).toBe(false)

    // Frame envelope variants
    const slotRef = 'asset_preview:lares.motion-viewers:lottie'
    expect(
      parseAssetPreviewFrameEnvelope({
        schema: ASSET_PREVIEW_FRAME_SCHEMA,
        slot_ref: slotRef,
        type: 'ready',
      }).ok,
    ).toBe(true)

    expect(
      parseAssetPreviewFrameEnvelope({
        schema: ASSET_PREVIEW_FRAME_SCHEMA,
        slot_ref: slotRef,
        type: 'host:load_asset',
        payload: {
          title: 'Hero Animation',
          mime: 'application/json',
          ext: 'lottie',
          byte_length: 4096,
          reduced_motion: false,
          theme: 'dark',
          buffer: new ArrayBuffer(16),
        },
      }).ok,
    ).toBe(true)

    // Rejects secret/host path fields inside host:load_asset payload
    expect(
      assetPreviewFrameEnvelopeSchema.safeParse({
        schema: ASSET_PREVIEW_FRAME_SCHEMA,
        slot_ref: slotRef,
        type: 'host:load_asset',
        payload: {
          title: 'Hero Animation',
          mime: 'application/json',
          byte_length: 16,
          token: 'secret_tok',
        },
      }).success,
    ).toBe(false)

    expect(
      parseAssetPreviewFrameEnvelope({
        schema: ASSET_PREVIEW_FRAME_SCHEMA,
        slot_ref: slotRef,
        type: 'rendered',
        width: 640,
        height: 480,
        duration_ms: 42,
      }).ok,
    ).toBe(true)

    expect(
      parseAssetPreviewFrameEnvelope({
        schema: ASSET_PREVIEW_FRAME_SCHEMA,
        slot_ref: slotRef,
        type: 'error',
        code: 'decode_failed',
        message: 'Invalid animation payload',
      }).ok,
    ).toBe(true)

    expect(
      parseAssetPreviewFrameEnvelope({
        schema: ASSET_PREVIEW_FRAME_SCHEMA,
        slot_ref: slotRef,
        type: 'resize',
        width: 800,
        height: 600,
      }).ok,
    ).toBe(true)
  })

  test('normalizeArtifact safely normalizes additive dominant_hsl and thumb_path and preserves backward compatibility', () => {
    const withSpatialFields = normalizeArtifact({
      artifact_ref: 'art_thumb_01',
      kind: 'image',
      title: 'Canvas Cover',
      mime: 'image/webp',
      size_bytes: 8192,
      created_at: NOW,
      sensitivity: 'public',
      preview: {
        width: 1280,
        height: 720,
        dominant_hsl: [180.25, 65.4, 48.1],
        thumb_path: '/v1/artifacts/art_thumb_01/thumb?w=320',
      },
      content_path: '/v1/artifacts/art_thumb_01/content',
    })
    expect(withSpatialFields.preview.dominant_hsl).toEqual([180.3, 65.4, 48.1])
    expect(withSpatialFields.preview.thumb_path).toBe('/v1/artifacts/art_thumb_01/thumb?w=320')

    // Invalid values are silently dropped (fail-closed)
    const withInvalidSpatial = normalizeArtifact({
      artifact_ref: 'art_thumb_02',
      kind: 'image',
      title: 'Bad Preview Fields',
      mime: 'image/png',
      size_bytes: 1024,
      created_at: NOW,
      sensitivity: 'public',
      preview: {
        dominant_hsl: [Number.NaN, 50, 50],
        thumb_path: '/Users/yeisme/thumb.png',
      },
    })
    expect(withInvalidSpatial.preview.dominant_hsl).toBeUndefined()
    expect(withInvalidSpatial.preview.thumb_path).toBeUndefined()

    expect(normalizeDominantHsl([0, 0, 0])).toEqual([0, 0, 0])
    expect(normalizeDominantHsl([360, 100, 100])).toEqual([360, 100, 100])
    expect(normalizeDominantHsl([-1, 50, 50])).toBeUndefined()
    expect(normalizeDominantHsl([120, 101, 50])).toBeUndefined()
    expect(normalizeArtifactThumbPath('/v1/artifacts/art_01/thumb')).toBe('/v1/artifacts/art_01/thumb')
    expect(normalizeArtifactThumbPath('/v1/artifacts/art_01/../secret/thumb')).toBeUndefined()
    expect(normalizeArtifactThumbPath('/v1/artifacts/art_01/content')).toBeUndefined()
  })

  test('normalizeCapabilities defaults new spatial/agent/preview capability flags to false fail-closed', () => {
    const empty = normalizeCapabilities({})
    expect(empty.features.spatial_canvas_v1).toBe(false)
    expect(empty.features.agent_asset_uri_v1).toBe(false)
    expect(empty.features.asset_preview_plugins_v1).toBe(false)

    const partial = normalizeCapabilities({
      features: {
        spatial_canvas_v1: true,
        agent_asset_uri_v1: 'yes',
        asset_preview_plugins_v1: 1,
      },
    })
    expect(partial.features.spatial_canvas_v1).toBe(true)
    expect(partial.features.agent_asset_uri_v1).toBe(false)
    expect(partial.features.asset_preview_plugins_v1).toBe(false)
  })
})

test('all registry prefixes round-trip with an optional independent version and anchor', () => {
  for (const prefix of ['art', 'ast', 'skl', 'mem', 'app', 'tpl', 'preset', 'cpk']) {
    const ref = prefix + '_audit_01'
    const uri = formatLaresAssetUri(ref + '@ver_002', { key: 'line', value: 12 })
    expect(uri).toBe('lares://asset/' + ref + '@ver_002#line=12')
    expect(parseLaresAssetUri(uri)).toMatchObject({ ok: true, value: { uri, ref, asset_ref: ref, version_id: 'ver_002', anchor: 'line=12' } })
    expect(extractLaresAssetUris(uri + ' ' + formatLaresAssetUri(ref))).toHaveLength(2)
  }
  for (const version of ['', 'ab', 'a'.repeat(81), 'ver_1@ver_2', 'id_rsa', '/etc/passwd', 'x%2f..', 'x%5Cabc', 'ver\n002']) {
    expect(parseLaresAssetUri('lares://asset/skl_audit_01@' + version)).toMatchObject({ ok: false, code: 'invalid_argument' })
  }
})
