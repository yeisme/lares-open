import { describe, expect, test } from 'bun:test';
import {
  LARES_ASSET_RESOLVE_MAX_BATCH,
  LARES_ASSET_URI_SCHEMA,
  SPATIAL_INDEX_SCHEMA,
  hasForbiddenHostPathDeep,
  parseAssetResolveResponse,
  parseSpatialAssetIndexResponse,
} from '../../packages/contracts/src/asset-uri.js';
import { computeDominantHsl, previewOf } from '../src/artifacts.js';
import {
  AgentAssetResolver,
  DEFAULT_ASSET_READ_MAX_BYTES,
  MAX_ASSET_READ_MAX_BYTES,
  assetUriResolverFor,
  attachAssetRegistry,
} from '../src/assets-hub/uri-resolver.js';
import { AssetRegistry } from '../src/assets-hub/registry.js';
import { ControlPlane, ControlPlaneApiError, createSeededControlPlane, FakeHermesAdapter } from '../src/core.js';
import { assetHubFor, createHttpHandler } from '../src/http/server.js';

const OWNER_A = 'owner_a';
const OWNER_B = 'owner_b';

function freshControl(owner = OWNER_A): ControlPlane {
  const control = createSeededControlPlane(new FakeHermesAdapter(), owner);
  control.fakeReplyDelayMs = null;
  control.artifacts.stepDelayMs = null;
  return control;
}

function captureApiError(fn: () => unknown): { status: number; code: string } | null {
  try {
    fn();
    return null;
  } catch (err) {
    if (err instanceof ControlPlaneApiError) {
      return { status: err.status, code: err.code };
    }
    throw err;
  }
}

async function sendHttp(
  handler: ReturnType<typeof createHttpHandler>,
  method: string,
  path: string,
  opts: { owner?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Response> {
  const res = await handler(
    new Request(`http://127.0.0.1${path}`, {
      method,
      headers: {
        'X-User-Ref': opts.owner ?? OWNER_A,
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(opts.headers ?? {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    }),
  );
  expect(res).toBeDefined();
  return res!;
}

/** Builds a minimal valid JPEG with SOF0 (0xC0) or SOF2 (0xC2) frame header. */
function makeJpeg(width: number, height: number, sofMarker: 0xc0 | 0xc2 = 0xc0): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46, // APP0 (len 6)
    0xff, sofMarker, 0x00, 0x0b, // SOF marker + len 11
    0x08, // precision
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00, // components stub
    0xff, 0xd9, // EOI
  ]);
}

function makeWebpVp8(width: number, height: number): Uint8Array {
  const out = new Uint8Array(30);
  out.set(new TextEncoder().encode('RIFF'), 0);
  out.set(new TextEncoder().encode('WEBP'), 8);
  out.set(new TextEncoder().encode('VP8 '), 12);
  out[23] = 0x9d;
  out[24] = 0x01;
  out[25] = 0x2a;
  out[26] = width & 0xff;
  out[27] = (width >> 8) & 0x3f;
  out[28] = height & 0xff;
  out[29] = (height >> 8) & 0x3f;
  return out;
}

function makeWebpVp8l(width: number, height: number): Uint8Array {
  const out = new Uint8Array(25);
  out.set(new TextEncoder().encode('RIFF'), 0);
  out.set(new TextEncoder().encode('WEBP'), 8);
  out.set(new TextEncoder().encode('VP8L'), 12);
  out[20] = 0x2f;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  out[21] = bits & 0xff;
  out[22] = (bits >>> 8) & 0xff;
  out[23] = (bits >>> 16) & 0xff;
  out[24] = (bits >>> 24) & 0xff;
  return out;
}

function makeWebpVp8x(width: number, height: number): Uint8Array {
  const out = new Uint8Array(30);
  out.set(new TextEncoder().encode('RIFF'), 0);
  out.set(new TextEncoder().encode('WEBP'), 8);
  out.set(new TextEncoder().encode('VP8X'), 12);
  const w = width - 1;
  const h = height - 1;
  out[24] = w & 0xff;
  out[25] = (w >>> 8) & 0xff;
  out[26] = (w >>> 16) & 0xff;
  out[27] = h & 0xff;
  out[28] = (h >>> 8) & 0xff;
  out[29] = (h >>> 16) & 0xff;
  return out;
}

const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
  0, 0, 0, 16, 0, 0, 0, 9,
  8, 6, 0, 0, 0,
]);

describe('AgentAssetResolver & lares://asset URI security boundaries', () => {
  test('assetUriResolverFor caches per ControlPlane and resolves artifacts + AssetRegistry records', () => {
    const control = freshControl();
    const r1 = assetUriResolverFor(control);
    const r2 = assetUriResolverFor(control);
    expect(r1).toBe(r2);
    expect(r1).toBeInstanceOf(AgentAssetResolver);

    const pub = control.artifacts.createArtifact(OWNER_A, {
      kind: 'markdown',
      title: 'Architecture Brief',
      mime: 'text/markdown',
      sensitivity: 'public',
      tags: ['design', 'v1'],
      collection: 'specs',
      preview: { excerpt: 'Opaque agent links work everywhere.' },
      content: { text: '# Architecture Brief\nSafe markdown body.' },
    });

    const hub = assetHubFor(control);
    const rec = hub.registry.upsert({
      owner_ref: OWNER_A,
      domain: 'compute_node',
      collector_id: 'fleet_compute',
      external_key: 'node:mac-studio',
      display_name: 'Mac Studio',
      health_state: 'healthy',
      summary: 'Online build node',
      opaque_ref: 'grt_fleet_mac_studio',
      tags: ['arm64'],
      metadata: { host_path: '/Users/yeisme/should-never-leak', region: 'local' },
    }).record;

    const batch = r1.resolveMany(
      OWNER_A,
      [
        `lares://asset/${pub.artifact_ref}#page=2`,
        pub.artifact_ref,
        `lares://asset/${rec.asset_ref}`,
      ],
      false,
    );

    expect(parseAssetResolveResponse(batch).ok).toBe(true);
    expect(hasForbiddenHostPathDeep(batch)).toBe(false);
    expect(batch.total).toBe(3);
    expect(batch.items[0]).toMatchObject({
      schema: LARES_ASSET_URI_SCHEMA,
      status: 'resolved',
      kind: 'artifact',
      ref: pub.artifact_ref,
      anchor: 'page=2',
      title: 'Architecture Brief',
      artifact_kind: 'markdown',
      collection: 'specs',
    });
    expect(batch.items[1]).toMatchObject({
      status: 'resolved',
      uri: `lares://asset/${pub.artifact_ref}`,
      ref: pub.artifact_ref,
    });
    expect(batch.items[2]).toMatchObject({
      status: 'resolved',
      kind: 'asset_record',
      ref: rec.asset_ref,
      domain: 'compute_node',
      title: 'Mac Studio',
      opaque_ref: 'grt_fleet_mac_studio',
    });
  });

  test('enforces cross-owner isolation (not_found / 404), device lock (locked / 423), and sensitive path blocking (403)', () => {
    const control = freshControl();
    const resolver = assetUriResolverFor(control);
    const registry = new AssetRegistry();
    attachAssetRegistry(control, registry);

    const privArt = control.artifacts.createArtifact(OWNER_A, {
      kind: 'document',
      title: 'Private Roadmap',
      mime: 'text/plain',
      sensitivity: 'private',
      preview: { excerpt: 'Top secret roadmap detail' },
      content: { text: 'Private roadmap content with sk-1234567890abcdef' },
    });

    const pubArt = control.artifacts.createArtifact(OWNER_A, {
      kind: 'document',
      title: 'Public Notes',
      mime: 'text/plain',
      sensitivity: 'public',
      preview: { excerpt: 'Visible even when locked' },
      content: { text: 'Public notes body' },
    });

    const wsNormal = registry.upsert({
      owner_ref: OWNER_A,
      domain: 'file_workspace',
      collector_id: 'workspace_files',
      external_key: 'workspace:design/hero.png',
      display_name: 'hero.png',
      health_state: 'healthy',
      opaque_ref: 'pa_ws_design_01',
    }).record;

    const sensitiveCases = [
      { key: '.ssh/id_rsa', name: 'id_rsa' },
      { key: 'project/.env.local', name: '.env.local' },
      { key: 'certs/server.pem', name: 'server.pem' },
      { key: 'certs/private.key', name: 'private.key' },
    ];
    const sensitiveRecords = sensitiveCases.map((tc) =>
      registry.upsert({
        owner_ref: OWNER_A,
        domain: 'file_workspace',
        collector_id: 'workspace_files',
        external_key: tc.key,
        display_name: tc.name,
        health_state: 'warning',
        opaque_ref: 'pa_ws_sensitive_01',
      }).record,
    );

    // 1. Cross-owner isolation -> not_found (resolve) and 404 (readContent / mintLinks)
    expect(resolver.resolveOne(OWNER_B, `lares://asset/${privArt.artifact_ref}`, false)).toMatchObject({
      status: 'not_found',
      error_code: 'not_found',
    });
    expect(resolver.resolveOne(OWNER_B, `lares://asset/${wsNormal.asset_ref}`, false)).toMatchObject({
      status: 'not_found',
      error_code: 'not_found',
    });
    expect(captureApiError(() => resolver.readContent(OWNER_B, `lares://asset/${privArt.artifact_ref}`, {}, false))).toEqual({
      status: 404,
      code: 'not_found',
    });
    expect(captureApiError(() => resolver.mintLinks(OWNER_B, [privArt.artifact_ref]))).toEqual({
      status: 404,
      code: 'not_found',
    });

    // 2. Device lock -> private artifact & file_workspace locked (redacted, zero excerpt) + 423 on readContent
    const lockedPriv = resolver.resolveOne(OWNER_A, `lares://asset/${privArt.artifact_ref}`, true);
    expect(lockedPriv).toMatchObject({
      status: 'locked',
      error_code: 'device_locked',
      sensitivity: 'private',
    });
    expect(lockedPriv.excerpt).toBeUndefined();
    expect(lockedPriv.title).toBeUndefined();
    expect(lockedPriv.content_path).toBeUndefined();

    const lockedWs = resolver.resolveOne(OWNER_A, `lares://asset/${wsNormal.asset_ref}`, true);
    expect(lockedWs).toMatchObject({
      status: 'locked',
      error_code: 'device_locked',
      domain: 'file_workspace',
    });
    expect(lockedWs.title).toBeUndefined();

    // Public artifact remains accessible while locked
    expect(resolver.resolveOne(OWNER_A, `lares://asset/${pubArt.artifact_ref}`, true).status).toBe('resolved');

    expect(captureApiError(() => resolver.readContent(OWNER_A, `lares://asset/${privArt.artifact_ref}`, {}, true))).toEqual({
      status: 423,
      code: 'device_locked',
    });
    expect(captureApiError(() => resolver.readContent(OWNER_A, `lares://asset/${wsNormal.asset_ref}`, {}, true))).toEqual({
      status: 423,
      code: 'device_locked',
    });

    // 3. Sensitive path denylist (.ssh/, .env*, *.pem, *.key) -> sensitive_blocked & 403
    for (const rec of sensitiveRecords) {
      const view = resolver.resolveOne(OWNER_A, `lares://asset/${rec.asset_ref}`, false);
      expect(view).toMatchObject({
        status: 'sensitive_blocked',
        error_code: 'sensitive_path_blocked',
      });
      expect(view.title).toBeUndefined();
      expect(captureApiError(() => resolver.readContent(OWNER_A, `lares://asset/${rec.asset_ref}`, {}, false))).toEqual({
        status: 403,
        code: 'sensitive_path_blocked',
      });
      expect(captureApiError(() => resolver.mintLinks(OWNER_A, [rec.asset_ref]))).toEqual({
        status: 403,
        code: 'sensitive_path_blocked',
      });
    }
  });

  test('rejects raw host paths and traversal attacks without echoing host paths', () => {
    const control = freshControl();
    const resolver = assetUriResolverFor(control);

    const attacks = [
      '/Users/alice/.env',
      '~/Documents/secret.txt',
      'C:\\Users\\alice\\keys\\id_rsa',
      'file:///etc/passwd',
      'lares://asset/art_valid01/../.env',
      'lares://asset/art_valid01%2fetc%2fpasswd',
      'lares://asset/art_valid01#slot=server.pem',
    ];

    const res = resolver.resolveMany(OWNER_A, attacks, false);
    expect(parseAssetResolveResponse(res).ok).toBe(true);
    expect(hasForbiddenHostPathDeep(res)).toBe(false);

    for (const item of res.items) {
      expect(item.status).toBe('invalid');
      expect(item.error_code).toBe('invalid_argument');
    }
    expect(res.items[0]!.uri).toBe('[redacted_invalid_uri]');
    expect(JSON.stringify(res)).not.toContain('/Users/alice');
    expect(JSON.stringify(res)).not.toContain('C:\\\\Users');

    for (const bad of attacks) {
      expect(captureApiError(() => resolver.readContent(OWNER_A, bad, {}, false))).toEqual({
        status: 400,
        code: 'invalid_argument',
      });
    }

    // Batch limit > 32 rejected
    const overBatch = Array.from({ length: LARES_ASSET_RESOLVE_MAX_BATCH + 1 }, (_, i) => `lares://asset/art_batch_${i}`);
    expect(captureApiError(() => resolver.resolveMany(OWNER_A, overBatch, false))).toEqual({
      status: 400,
      code: 'invalid_argument',
    });
  });

  test('readContent enforces byte bounds (64KiB default, 256KiB cap), offset pagination, and secret redaction', () => {
    const control = freshControl();
    const resolver = assetUriResolverFor(control);

    const secretLine = 'TOKEN=sk-supersecret1234567890 AUTH=Bearer abcdefghijklmnop12345\n';
    const bigText = secretLine + 'A'.repeat(300_000);
    const bigArt = control.artifacts.createArtifact(OWNER_A, {
      kind: 'document',
      title: 'Large Log',
      mime: 'text/plain',
      sensitivity: 'public',
      content: { text: bigText },
    });

    // Default cap 65536 bytes + secret redaction
    const defRead = resolver.readContent(OWNER_A, `lares://asset/${bigArt.artifact_ref}`, {}, false);
    expect(defRead.encoding).toBe('utf-8');
    expect(defRead.size_bytes).toBe(Buffer.byteLength(bigText));
    expect(defRead.truncated).toBe(true);
    expect(defRead.redacted).toBe(true);
    expect(defRead.content).not.toContain('sk-supersecret1234567890');
    expect(defRead.content).not.toContain('abcdefghijklmnop12345');
    expect(defRead.content).toContain('[redacted]');
    expect(Buffer.byteLength(defRead.content)).toBeLessThanOrEqual(DEFAULT_ASSET_READ_MAX_BYTES);

    // Hard cap 262144 bytes even if caller asks for 1MB
    const cappedRead = resolver.readContent(OWNER_A, `lares://asset/${bigArt.artifact_ref}`, { maxBytes: 1_000_000, offset: 100 }, false);
    expect(cappedRead.truncated).toBe(true);
    expect(Buffer.byteLength(cappedRead.content)).toBe(MAX_ASSET_READ_MAX_BYTES);

    // Tail read with offset -> truncated false
    const tailOffset = Buffer.byteLength(bigText) - 50;
    const tailRead = resolver.readContent(OWNER_A, `lares://asset/${bigArt.artifact_ref}`, { offset: tailOffset, maxBytes: 200 }, false);
    expect(tailRead.truncated).toBe(false);
    expect(tailRead.content).toBe('A'.repeat(50));

    // Base64 encoding on uploaded PNG
    const uploaded = control.artifacts.upload(OWNER_A, { bytes: TINY_PNG, mime: 'image/png', title: 'Tiny PNG' });
    const binRead = resolver.readContent(OWNER_A, `lares://asset/${uploaded.artifact_ref}`, {}, false);
    expect(binRead.encoding).toBe('base64');
    expect(Buffer.from(binRead.content, 'base64')).toEqual(Buffer.from(TINY_PNG));
    expect(binRead.truncated).toBe(false);

    // AssetRecord content read strips forbidden host_path / rootPath keys
    const hub = assetHubFor(control);
    const nodeRec = hub.registry.upsert({
      owner_ref: OWNER_A,
      domain: 'compute_node',
      collector_id: 'fleet_compute',
      external_key: 'node:mini',
      display_name: 'Mac Mini',
      health_state: 'healthy',
      summary: 'Node at /Users/yeisme/work with sk-abcdefgh12345678',
      metadata: { rootPath: '/Users/yeisme', host_path: '/Users/yeisme/secret', cpus: 10 },
    }).record;
    const recRead = resolver.readContent(OWNER_A, `lares://asset/${nodeRec.asset_ref}`, {}, false);
    expect(recRead.mime).toBe('application/json');
    expect(recRead.redacted).toBe(true);
    expect(recRead.content).not.toContain('/Users/yeisme');
    expect(recRead.content).not.toContain('rootPath');
    expect(recRead.content).not.toContain('host_path');
    expect(recRead.content).not.toContain('sk-abcdefgh12345678');
  });

  test('search, mintLinks, and buildPromptGroundingBlock enforce owner isolation, lock redaction, and zero host paths', () => {
    const control = freshControl();
    const resolver = assetUriResolverFor(control);
    const hub = assetHubFor(control);

    const a1 = control.artifacts.createArtifact(OWNER_A, {
      kind: 'markdown',
      title: 'Design System Guide',
      mime: 'text/markdown',
      sensitivity: 'public',
      tags: ['ui'],
      collection: 'docs',
      preview: { excerpt: 'Tokens live at /Users/yeisme/repo/tokens.ts with key sk-1234567890abcd' },
      content: { text: 'Safe body' },
    });
    const aPriv = control.artifacts.createArtifact(OWNER_A, {
      kind: 'document',
      title: 'Private Journal',
      mime: 'text/plain',
      sensitivity: 'private',
      preview: { excerpt: 'unique-secret-needle-xyz' },
      content: { text: 'unique-secret-needle-xyz' },
    });
    const otherArt = control.artifacts.createArtifact(OWNER_B, {
      kind: 'markdown',
      title: 'Other Owner Spec',
      mime: 'text/markdown',
      sensitivity: 'public',
      content: { text: 'Not visible to owner A' },
    });
    const sensitiveRec = hub.registry.upsert({
      owner_ref: OWNER_A,
      domain: 'file_workspace',
      collector_id: 'workspace_files',
      external_key: '.env.production',
      display_name: '.env.production',
      health_state: 'warning',
    }).record;

    // Search unlocked finds a1 and aPriv, omits sensitiveRec and otherArt
    const sUnlocked = resolver.search(OWNER_A, { q: 'unique-secret-needle-xyz' }, false);
    expect(sUnlocked.items.map((i) => i.ref)).toEqual([aPriv.artifact_ref]);

    // Search locked MUST NOT match masked private excerpt
    const sLocked = resolver.search(OWNER_A, { q: 'unique-secret-needle-xyz' }, true);
    expect(sLocked.total).toBe(0);

    const sEnv = resolver.search(OWNER_A, { q: 'env' }, false);
    expect(sEnv.items.some((i) => i.ref === sensitiveRec.asset_ref)).toBe(false);

    // mintLinks verifies owner & formats both uri and markdown
    const minted = resolver.mintLinks(OWNER_A, [a1.artifact_ref], 'markdown');
    expect(minted.items).toEqual([
      {
        ref: a1.artifact_ref,
        uri: `lares://asset/${a1.artifact_ref}`,
        markdown: `[Design System Guide](lares://asset/${a1.artifact_ref})`,
        title: 'Design System Guide',
      },
    ]);

    // buildPromptGroundingBlock attaches only authorized resolved art_* and omits cross-owner/locked/malicious
    const prompt = [
      `Review lares://asset/${a1.artifact_ref} and lares://asset/${aPriv.artifact_ref}.`,
      `Ignore cross-owner lares://asset/${otherArt.artifact_ref} and attack lares://asset/${a1.artifact_ref}/../.env.`,
    ].join(' ');
    const groundedLocked = resolver.buildPromptGroundingBlock(OWNER_A, prompt, true);
    expect(groundedLocked.artifact_refs).toEqual([a1.artifact_ref]);
    expect(groundedLocked.grounding_text).toContain('[Referenced Assets]');
    expect(groundedLocked.grounding_text).toContain(`lares://asset/${a1.artifact_ref}`);
    expect(groundedLocked.grounding_text).toContain('[locked: unlock device to access]');
    expect(groundedLocked.grounding_text).not.toContain(otherArt.artifact_ref);
    expect(groundedLocked.grounding_text).not.toContain('/Users/yeisme');
    expect(groundedLocked.grounding_text).not.toContain('sk-1234567890abcd');
  });
});

describe('Artifact preview sniffing, spatialIndex, thumbnail & HTTP wiring', () => {
  test('previewOf sniffs JPEG SOF0/SOF2, WebP VP8/VP8L/VP8X dimensions and deterministic non-hex dominant_hsl', () => {
    const jpgSof0 = previewOf('image', 'image/jpeg', makeJpeg(1280, 720, 0xc0));
    expect(jpgSof0.width).toBe(1280);
    expect(jpgSof0.height).toBe(720);
    expect(jpgSof0.dominant_hsl).toHaveLength(3);

    const jpgSof2 = previewOf('image', 'image/jpeg', makeJpeg(640, 480, 0xc2));
    expect(jpgSof2.width).toBe(640);
    expect(jpgSof2.height).toBe(480);

    const vp8 = previewOf('image', 'image/webp', makeWebpVp8(800, 600));
    expect(vp8.width).toBe(800);
    expect(vp8.height).toBe(600);

    const vp8l = previewOf('image', 'image/webp', makeWebpVp8l(512, 384));
    expect(vp8l.width).toBe(512);
    expect(vp8l.height).toBe(384);

    const vp8x = previewOf('image', 'image/webp', makeWebpVp8x(1920, 1080));
    expect(vp8x.width).toBe(1920);
    expect(vp8x.height).toBe(1080);

    // Deterministic HSL bounds
    const h1 = computeDominantHsl('image', TINY_PNG);
    const h2 = computeDominantHsl('image', TINY_PNG);
    expect(h1).toEqual(h2);
    expect(h1[0]).toBeGreaterThanOrEqual(0);
    expect(h1[0]).toBeLessThanOrEqual(360);
    expect(h1[1]).toBeGreaterThanOrEqual(0);
    expect(h1[1]).toBeLessThanOrEqual(100);
    expect(h1[2]).toBeGreaterThanOrEqual(0);
    expect(h1[2]).toBeLessThanOrEqual(100);
  });

  test('spatialIndex supports limit up to 2000, pagination, filters, and lock redaction; thumbnail enforces 423 and CSP', async () => {
    const control = freshControl();
    const handler = createHttpHandler(control);

    // Add a private SVG artifact & a private note artifact
    const privSvg = control.artifacts.createArtifact(OWNER_A, {
      kind: 'image',
      title: 'Private Vector',
      mime: 'image/svg+xml',
      sensitivity: 'private',
      tags: ['vector'],
      collection: 'boards',
      preview: { width: 400, height: 300, excerpt: 'hidden-svg-excerpt' },
      content: { text: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"></svg>' },
    });

    const pubSvg = control.artifacts.createArtifact(OWNER_A, {
      kind: 'image',
      title: 'Public Vector',
      mime: 'image/svg+xml',
      sensitivity: 'public',
      tags: ['vector'],
      collection: 'boards',
      preview: { width: 200, height: 200 },
      content: { text: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"></svg>' },
    });

    // HTTP GET /v1/artifacts/spatial-index (unlocked)
    const idx1Res = await sendHttp(handler, 'GET', '/v1/artifacts/spatial-index?limit=3&collection=boards');
    expect(idx1Res.status).toBe(200);
    const idx1 = (await idx1Res.json()) as {
      schema: string;
      items: Array<{ artifact_ref: string; agent_uri: string; excerpt?: string; thumb_path?: string; dominant_hsl?: number[] }>;
      total: number;
      next_cursor: string | null;
      revision: number;
    };
    expect(idx1.schema).toBe(SPATIAL_INDEX_SCHEMA);
    expect(parseSpatialAssetIndexResponse(idx1).ok).toBe(true);
    expect(idx1.total).toBe(2);
    expect(idx1.revision).toBeGreaterThan(0);
    expect(idx1.items.every((it) => it.agent_uri === `lares://asset/${it.artifact_ref}`)).toBe(true);
    expect(idx1.items.find((it) => it.artifact_ref === privSvg.artifact_ref)?.excerpt).toBe('hidden-svg-excerpt');
    expect(idx1.items.find((it) => it.artifact_ref === pubSvg.artifact_ref)?.thumb_path).toBe(`/v1/artifacts/${pubSvg.artifact_ref}/thumb`);

    // Pagination check across seeded items with limit=2
    const p1 = (await (await sendHttp(handler, 'GET', '/v1/artifacts/spatial-index?limit=2')).json()) as {
      items: Array<{ artifact_ref: string }>;
      next_cursor: string | null;
      total: number;
    };
    expect(p1.items).toHaveLength(2);
    expect(p1.next_cursor).toBe('2');
    const p2 = (await (await sendHttp(handler, 'GET', `/v1/artifacts/spatial-index?limit=2&cursor=${p1.next_cursor}`)).json()) as {
      items: Array<{ artifact_ref: string }>;
    };
    expect(p2.items).toHaveLength(2);
    expect(p2.items[0]!.artifact_ref).not.toBe(p1.items[0]!.artifact_ref);

    // Limit cap supports up to 2000
    const largeLimit = control.artifacts.spatialIndex(OWNER_A, false, { limit: '2500' });
    expect(largeLimit.total).toBeGreaterThan(0);
    expect(largeLimit.items.length).toBe(largeLimit.total);

    // Thumbnail headers & SVG sandbox CSP
    const thumbRes = await sendHttp(handler, 'GET', `/v1/artifacts/${pubSvg.artifact_ref}/thumb?w=320`);
    expect(thumbRes.status).toBe(200);
    expect(thumbRes.headers.get('cache-control')).toBe('private, max-age=600');
    expect(thumbRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(thumbRes.headers.get('content-security-policy')).toBe('sandbox');
    expect(thumbRes.headers.get('x-lares-thumb-width')).toBe('320');

    // Cross-owner thumbnail -> 404
    const crossThumb = await sendHttp(handler, 'GET', `/v1/artifacts/${pubSvg.artifact_ref}/thumb`, { owner: OWNER_B });
    expect(crossThumb.status).toBe(404);

    // Lock device: private spatial index excerpt/thumb masked, private thumb -> 423, POST /v1/assets/resolve honors lock
    control.store.deviceLocked.set(OWNER_A, true);
    try {
      const lockedIdx = (await (await sendHttp(handler, 'GET', '/v1/artifacts/spatial-index?collection=boards')).json()) as {
        items: Array<{ artifact_ref: string; excerpt?: string; thumb_path?: string }>;
        device_locked: boolean;
      };
      expect(lockedIdx.device_locked).toBe(true);
      const privItem = lockedIdx.items.find((it) => it.artifact_ref === privSvg.artifact_ref);
      expect(privItem).toBeDefined();
      expect(privItem?.excerpt).toBeUndefined();
      expect(privItem?.thumb_path).toBeUndefined();

      // Search query `q` must not match hidden private excerpt when locked
      const probeIdx = (await (await sendHttp(handler, 'GET', '/v1/artifacts/spatial-index?q=hidden-svg-excerpt')).json()) as {
        total: number;
      };
      expect(probeIdx.total).toBe(0);

      // Private thumbnail -> 423 device_locked; public thumbnail -> 200
      const lockedThumb = await sendHttp(handler, 'GET', `/v1/artifacts/${privSvg.artifact_ref}/thumb`);
      expect(lockedThumb.status).toBe(423);
      expect(((await lockedThumb.json()) as { error: { code: string } }).error.code).toBe('device_locked');
      expect((await sendHttp(handler, 'GET', `/v1/artifacts/${pubSvg.artifact_ref}/thumb`)).status).toBe(200);

      // POST /v1/assets/resolve over HTTP
      const resolveRes = await sendHttp(handler, 'POST', '/v1/assets/resolve', {
        body: {
          uris: [
            `lares://asset/${pubSvg.artifact_ref}`,
            `lares://asset/${privSvg.artifact_ref}`,
            '/Users/alice/.env',
          ],
        },
      });
      expect(resolveRes.status).toBe(200);
      const resolvedBody = (await resolveRes.json()) as {
        schema: string;
        device_locked: boolean;
        items: Array<{ status: string; error_code?: string; uri: string }>;
      };
      expect(parseAssetResolveResponse(resolvedBody).ok).toBe(true);
      expect(hasForbiddenHostPathDeep(resolvedBody)).toBe(false);
      expect(resolvedBody.device_locked).toBe(true);
      expect(resolvedBody.items.map((i) => i.status)).toEqual(['resolved', 'locked', 'invalid']);
      expect(resolvedBody.items[2]!.uri).toBe('[redacted_invalid_uri]');

      // POST /v1/assets/resolve rejects invalid body (empty uris -> 400)
      const badResolve = await sendHttp(handler, 'POST', '/v1/assets/resolve', { body: { uris: [] } });
      expect(badResolve.status).toBe(400);
    } finally {
      control.store.deviceLocked.set(OWNER_A, false);
    }
  });
});
