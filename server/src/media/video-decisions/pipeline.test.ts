import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { executeCliArgs } from '../../cli.js';
import { ControlPlane } from '../../core.js';
import { createHttpHandler } from '../../http/server.js';
import { residentFor } from '../../resident/service.js';
import { PersonalAssistantMcpServer } from '../../mcp.js';
import { executeNativeTool } from '../../runtime/native-tools.js';
import { restoreStore, serializeStore } from '../../persistence.js';
import {
  type DecisionQuestion,
  VideoCutPlanSchema,
  type VideoSegmentCandidate,
} from '../../../../packages/contracts/src/gemini-decisions.js';
import { analyzeVideo, applyHumanRulings, executeVideoPlan, reconcileVideoPlan } from './pipeline.js';
import { probeMedia, runMediaCommand, safeVideoPath, segmentVideo } from './segmenter.js';
import { generateCmx3600Edl, generateFcpxml11, renderRoughCutMp4 } from './executors/headless-executor.js';
import { buildSegmentDecisionQuestions, presets } from './presets.js';
import { videoAction } from './routes.js';
import type { Editroom } from './editroom.js';
import type { DecisionClientOptions } from '../../decisions/client.js';

let dir: string, path: string, priorKey: string | undefined, priorMedia: string | undefined;
const owner = 'video-owner';
beforeAll(async () => {
  priorKey = process.env.GEMINI_API_KEY;
  priorMedia = process.env.LARES_ENABLE_MEDIA;
  process.env.GEMINI_API_KEY = 'video-test-key';
  process.env.LARES_ENABLE_MEDIA = '1';
  dir = await mkdtemp(join(tmpdir(), 'gd1-video-test-'));
  path = join(dir, 'A & B.mp4');
  await runMediaCommand('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    ...['black', 'white', 'black', 'white'].flatMap(
      (c) => ['-f', 'lavfi', '-i', 'color=c=' + c + ':s=160x120:r=20:d=3'],
    ),
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=44100:duration=12',
    '-filter_complex',
    "[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[v];[4:a]volume=enable='between(t,3,6)':volume=0[a]",
    '-map',
    '[v]',
    '-map',
    '[a]',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    '-pix_fmt',
    'yuv420p',
    path,
  ]);
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  if (priorKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = priorKey;
  if (priorMedia === undefined) delete process.env.LARES_ENABLE_MEDIA;
  else process.env.LARES_ENABLE_MEDIA = priorMedia;
});
function provider() {
  let uploaded = 0, passes = 0, deleted = 0;
  const fetchImpl: NonNullable<DecisionClientOptions['fetchImpl']> = async (url, init) => {
    const origin = new URL(url).origin;
    if (init.method === 'DELETE') {
      deleted++;
      return new Response(null, { status: 204 });
    }
    if (url.includes('uploadType=resumable')) {
      return new Response(null, { headers: { 'x-goog-upload-url': origin + '/session' } });
    }
    if (url.endsWith('/session')) {
      const file = join(dir, 'uploaded-' + crypto.randomUUID() + '.mp4');
      await Bun.write(file, init.body as Blob);
      const media = await probeMedia(file);
      expect(media.fps).toBe(uploaded ? 4 : 1.5);
      if (uploaded) expect(media.duration).toBeLessThan(4);
      return Response.json({
        file: { name: 'files/proxy' + (++uploaded), uri: origin + '/files/current', state: 'ACTIVE' },
      });
    }
    if (!url.endsWith('/decisions')) throw Error('Unexpected provider request');
    const b = JSON.parse(String(init.body));
    const zoom = b.input[0].videoMetadata.fps === 4;
    expect(zoom).toBe(passes++ > 0);
    const results = Object.fromEntries(
      Object.entries(b.questions as Record<string, DecisionQuestion>).map(([key, q]) => {
        const [, idx, metric] = /^seg_(\d+)__(.+)$/.exec(key)!;
        const i = Number(idx), confidence = i === 1 ? 0.69 : 0.97;
        if (zoom) expect(q.instructions.startsWith('[0s')).toBe(true);
        if (q.type === 'noul') {
          return [key, {
            noul: metric === 'keep'
              ? [0.12, 0.52, 0.89, 0.98][i] ?? 0.9
              : metric === 'is_first_3s_hook' && i === 3
              ? 0.99
              : 0.01,
            confidence,
          }];
        }
        if (q.type === 'score') return [key, { score: i === 3 ? 5 : 2, probabilities: { 5: 1 }, confidence }];
        const choice = metric === 'shot_role'
          ? i === 3 ? 'cold_open_hook' : 'a_roll'
          : metric === 'recommended_speed'
          ? 'ramp_fast_2x'
          : 'dissolve';
        return [key, { choice, probabilities: { [choice]: 1 }, confidence }];
      }),
    );
    return Response.json({
      results,
      usageMetadata: { promptTokenCount: 800, totalTokenCount: 800, candidatesTokenCount: 0 },
    });
  };
  return { fetchImpl, stats: () => ({ uploaded, passes, deleted }) };
}
test(
  'pre-cut produces semantic intervals, real JPEGs and a low-fps video/audio proxy, and cleans its directory',
  async () => {
    const c = new ControlPlane();
    try {
      const stage = await segmentVideo(c, owner, { kind: 'local_file', path });
      try {
        const g = stage.groups[0];
        expect(g.info).toMatchObject({ width: 160, height: 120, duration: 12, audio: true });
        expect(g.segments.length).toBeGreaterThanOrEqual(4);
        expect(g.segments.every((s) => s.duration_s >= 2 && s.duration_s <= 15)).toBe(true);
        expect(g.segments.some((s) => (s.pre_metrics?.silence_ratio ?? 0) > 0.9)).toBe(true);
        expect(g.segments[0].thumbnail_url).toStartWith('data:image/jpeg;base64,/9j/');
        expect(await probeMedia(g.proxyPath)).toMatchObject({ height: 480, audio: true, fps: 1.5 });
      } finally {
        await stage.cleanup();
      }
      expect(await stat(stage.dir).catch(() => undefined)).toBeUndefined();
    } finally {
      c.dispose();
    }
  },
  30000,
);

test('rejects traversal, sensitive components, symlink targets and unsupported formats', async () => {
  const sensitive = join(dir, '.envbackup.mp4');
  await writeFile(sensitive, 'test');
  const link = join(dir, 'link.mp4');
  await symlink(sensitive, link);
  for (
    const p of [
      link,
      dir + '/../ok.mp4',
      dir + '/.ssh/ok.mp4',
      dir + '/.env.local/ok.mp4',
      dir + '/x.key',
      dir + '/x.pem',
    ]
  ) await expect(safeVideoPath(p)).rejects.toMatchObject({ status: 403 });
  await expect(safeVideoPath(dir + '/audio.mp3')).rejects.toMatchObject({ status: 400 });
});
test('Editroom segmentation consumes media, analysis and transcript time anchors', async () => {
  const c = new ControlPlane();
  const names: string[] = [];
  const room: Editroom = {
    has: () => true,
    async call(n) {
      names.push(n);
      return (n === 'list_media'
        ? { assets: [{ asset_id: 'asset-original', path }] }
        : n === 'analyze_media'
        ? { moments: [{ start: 0, end: 4 }, { start: 4, end: 8 }, { start: 8, end: 12 }] }
        : { segments: [{ start: 0, end: 4, text: 'Opening line.' }] }) as Record<string, unknown>;
    },
  };
  try {
    const stage = await segmentVideo(c, owner, { kind: 'editroom_project', asset_ids: ['asset-original'] }, {
      editroom: room,
    });
    try {
      expect(names).toEqual(['list_media', 'analyze_media', 'get_transcript']);
      expect(stage.groups[0].segments[0]).toMatchObject({
        asset_id: 'asset-original',
        start_s: 0,
        end_s: 4,
        transcript_excerpt: 'Opening line.',
      });
    } finally {
      await stage.cleanup();
    }
  } finally {
    c.dispose();
  }
}, 30000);

test('preset compiler limits complete segment batches and validates custom rubric', () => {
  const samples: VideoSegmentCandidate[] = Array.from(
    { length: 223 },
    (_, i) => ({
      index: i,
      segment_id: 'seg_' + i,
      source_ref: 'source',
      start_s: i * 3,
      end_s: i * 3 + 3,
      duration_s: 3,
    }),
  );
  for (const p of presets.presets.filter((p) => p.id !== 'custom')) {
    const batches = buildSegmentDecisionQuestions(samples, p.id);
    expect(batches.every((b) => Object.keys(b).length <= 1000)).toBe(true);
    expect(batches.reduce((n, b) => n + Object.keys(b).length, 0)).toBe(223 * p.questions_per_segment);
  }
  expect(() => buildSegmentDecisionQuestions(samples, 'custom', {})).toThrow();
  expect(
    buildSegmentDecisionQuestions(samples, 'custom', { quality: { type: 'noul', instructions: 'Is it sharp?' } })[0],
  ).toHaveProperty('seg_1__quality');
});

test(
  'scoring, zoom, optimistic ruling, real rough cut, deterministic interchange and partial Editroom execution',
  async () => {
    const c = new ControlPlane(), restored = new ControlPlane(), fake = provider();
    try {
      const plan = await analyzeVideo(c, owner, {
        source: { kind: 'local_file', path },
        title: 'A & B',
        preset_id: 'short_form_retention',
        enable_zoom_rescore: true,
        max_zoom_rescore_segments: 1,
      }, fake);
      expect(VideoCutPlanSchema.safeParse(plan).success).toBe(true);
      expect(fake.stats()).toEqual({ passes: 2, uploaded: 2, deleted: 2 });
      expect(plan.summary).toMatchObject({
        needs_you_count: 1,
        auto_cut_count: 1,
        zoom_rescored_count: 1,
        estimated_input_tokens: 1600,
      });
      expect(plan.segments.find((s) => s.index === 3)?.order_index).toBe(0);
      expect(residentFor(c).inbox(owner).items.some((i) => i.target.ref === plan.plan_ref && i.needs_decision)).toBe(
        true,
      );
      const rules = { rulings: [{ segment_id: 'seg_1', action: 'keep' as const }] };
      expect(() => applyHumanRulings(c, 'foreign', plan.plan_ref, rules)).toThrow();
      expect(() => applyHumanRulings(c, owner, plan.plan_ref, rules, '"2"')).toThrow();
      applyHumanRulings(c, owner, plan.plan_ref, rules, '"1"');
      expect(plan).toMatchObject({ status: 'ready', version: 2, summary: { needs_you_count: 0 } });
      expect(residentFor(c).inbox(owner).items.some((i) => i.target.ref === plan.plan_ref)).toBe(false);
      const xml = generateFcpxml11(plan);
      expect(xml).toContain('<fcpxml version="1.11">');
      expect(xml).toContain('A &amp; B');
      expect(generateFcpxml11(plan)).toBe(xml);
      const xmlPath = join(dir, 'edit.fcpxml');
      await writeFile(xmlPath, xml);
      await runMediaCommand('xmllint', ['--noout', xmlPath]);
      const edl = generateCmx3600Edl(plan);
      expect(edl.split('\n')[3]).toMatch(/^001\s+AX\s+V\s+C/);
      expect(edl).toContain('FCM: NON-DROP FRAME');
      expect(generateCmx3600Edl(plan)).toBe(edl);
      const out = join(dir, 'rough.mp4');
      await renderRoughCutMp4(plan, out, { loudness_lufs: -16 });
      const media = await probeMedia(out);
      expect(media.audio).toBe(true);
      expect(media.duration).toBeCloseTo(plan.summary.kept_duration_s, 1);
      await runMediaCommand('ffmpeg', ['-v', 'error', '-i', out, '-f', 'null', '-']);
      const called: string[] = [];
      const room: Editroom = {
        has: () => true,
        async call(n, args) {
          called.push(n);
          if (n === 'import_media') {
            expect(args).toEqual({ paths: [await safeVideoPath(path)] });
            return { asset_id: 'asset-a' };
          }
          if (n === 'add_clip') {
            expect(args.track).toBe('V1');
            expect(args.asset_id).toBe('asset-a');
            if (called.filter((v) => v === n).length === 2) throw Error('disconnect');
            return { clip_id: 'clip-first' };
          }
          if (n === 'get_project') return { clips: [{ clip_id: 'clip-first' }] };
          return {};
        },
      };
      const req = { target: 'editroom_mcp' as const, confirmed: true };
      await expect(
        executeVideoPlan(c, owner, plan.plan_ref, req, 'unavailable', { has: () => false, call: room.call }),
      ).rejects.toMatchObject({ code: 'editroom_unavailable' });
      const receipt = await executeVideoPlan(c, owner, plan.plan_ref, req, 'partial', room);
      expect(receipt).toMatchObject({
        status: 'unknown',
        reconcile_required: true,
        applied_clip_ids: ['clip-first'],
      });
      expect(called).toEqual(['import_media', 'add_clip', 'set_speed_ramp', 'add_clip']);
      await expect(executeVideoPlan(c, owner, plan.plan_ref, req, 'different', room)).rejects.toMatchObject({
        status: 409,
      });
      restoreStore(restored.store, serializeStore(c.store));
      const snapshot = await reconcileVideoPlan(restored, owner, plan.plan_ref, room);
      expect(snapshot.status).toBe('unknown');
      expect(called.at(-1)).toBe('get_project');
      expect(called.filter((n) => n === 'add_clip')).toHaveLength(2);
    } finally {
      c.dispose();
      restored.dispose();
    }
  },
  30000,
);

test('approved Editroom order and receipt, HTTP confirmation/replay/version, native Tier 2 gate', async () => {
  const c = new ControlPlane(), fake = provider();
  try {
    const plan = await analyzeVideo(c, owner, {
      source: { kind: 'local_file', path },
      preset_id: 'short_form_retention',
      enable_zoom_rescore: false,
    }, fake);
    const handler = createHttpHandler(c);
    const send = (action: string, body: unknown, key: string, version?: string) =>
      handler(
        new Request('http://localhost/v1/media/video-decisions/' + plan.plan_ref + '/' + action, {
          method: 'POST',
          body: JSON.stringify(body),
          headers: { 'x-user-ref': owner, 'idempotency-key': key, ...(version && { 'if-match': version }) },
        }),
      );
    const rules = { rulings: [{ segment_id: 'seg_1', action: 'cut' }] };
    expect((await send('ruling', rules, 'stale', '7'))?.status).toBe(409);
    expect((await send('ruling', rules, 'valid', '1'))?.status).toBe(200);
    expect((await send('execute', { target: 'edl', confirmed: false }, 'no'))?.status).toBe(403);
    const ctx = { control: c, owner, botRef: 'bot', threadKey: 'thread' };
    const args = { plan_ref: plan.plan_ref, target: 'edl', confirmed: true };
    const bot = await executeNativeTool(ctx, 'video_decision_execute', args);
    expect(bot.status).toBe('approval_required');
    const intent = c.store.actionIntents.get(JSON.parse(bot.content).intent_ref)!;
    expect(intent).toMatchObject({ risk_tier: 2, status: 'awaiting_approval', effect: 'video_decision_execute' });
    expect(
      (await executeNativeTool(ctx, 'video_decision_execute', { ...args, approval_digest: intent.payload_digest }))
        .status,
    ).toBe('approval_required');
    c.approveActionIntent(owner, intent.resource_id, {
      intent_revision: intent.revision,
      payload_digest: intent.payload_digest,
      decision: 'approve',
    });
    expect(
      (await executeNativeTool(ctx, 'video_decision_execute', {
        ...args,
        approval_digest: intent.payload_digest,
        target: 'fcpxml',
      })).status,
    ).toBe('approval_required');
    const approved = await executeNativeTool(ctx, 'video_decision_execute', {
      ...args,
      approval_digest: intent.payload_digest,
    });
    expect(approved.status).toBe('ok');
    expect(JSON.parse(approved.content)).toMatchObject({ target: 'edl', status: 'succeeded' });
    const votes = await send('execute', { target: 'edl', confirmed: true }, 'export');
    expect(votes?.status).toBe(200);
    expect(await (await send('execute', { target: 'edl', confirmed: true }, 'export'))?.json()).toEqual(
      await votes?.json(),
    );
    let count = 0;
    const names: string[] = [];
    const room: Editroom = {
      has: () => true,
      async call(n) {
        names.push(n);
        return n === 'import_media' ? { asset_id: 'A' } : n === 'add_clip' ? { clip_id: 'c' + ++count } : {};
      },
    };
    const receipt = await executeVideoPlan(
      c,
      owner,
      plan.plan_ref,
      { target: 'editroom_mcp', confirmed: true, export_after_edit: true },
      'edit',
      room,
    );
    expect(receipt.applied_clip_ids).toHaveLength(plan.summary.auto_keep_count);
    expect(receipt).toMatchObject({ status: 'succeeded', undo_hint: 'editroom.history' });
    expect(names.slice(-2)).toEqual(['save_project', 'export']);
    c.store.deviceLocked.set(owner, true);
    expect((await send('execute', { target: 'edl', confirmed: true }, 'export'))?.status).toBe(423);
  } finally {
    c.dispose();
  }
}, 30000);

test('every media decision route is 501 when disabled, core status and MCP discovery stay available', async () => {
  const c = new ControlPlane();
  process.env.LARES_ENABLE_MEDIA = 'false';
  try {
    const handler = createHttpHandler(c);
    for (
      const [method, sub] of [
        ['GET', ''],
        ['GET', '/presets'],
        ['POST', '/analyze'],
        ['GET', '/ref'],
        ['POST', '/ref/ruling'],
        ['POST', '/ref/execute'],
        ['POST', '/ref/reconcile'],
      ]
    ) {
      const r = await handler(
        new Request('http://localhost/v1/media/video-decisions' + sub, { method, headers: { 'x-user-ref': owner } }),
      );
      expect(r?.status).toBe(501);
      expect((await r?.json()).error.code).toBe('extension_disabled');
    }
    const mcp = new PersonalAssistantMcpServer(c, owner);
    expect(mcp.search(owner, { query: 'decision.' }).actions.map((a) => a.action).sort()).toEqual([
      'decision.evaluate',
      'decision.status',
    ]);
    expect((await mcp.execute(owner, { action: 'decision.status' })).data).toMatchObject({
      vertical_media_enabled: false,
    });
    await expect(videoAction(c, owner, 'presets', {})).rejects.toMatchObject({ status: 501 });
  } finally {
    c.dispose();
    process.env.LARES_ENABLE_MEDIA = '1';
  }
});

test('HTTP analysis replays without extra uploads, and the resulting plan is shared with CLI and MCP', async () => {
  const c = new ControlPlane();
  const fake = provider();
  const upstream = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(async (url: RequestInfo | URL, init?: RequestInit) => fake.fetchImpl(String(url), init!), {
      preconnect: fetch.preconnect,
    }),
  );
  try {
    const handler = createHttpHandler(c);
    const post = () =>
      handler(
        new Request('http://localhost/v1/media/video-decisions/analyze', {
          method: 'POST',
          headers: { 'x-user-ref': owner, 'idempotency-key': 'analyze-once' },
          body: JSON.stringify({
            source: { kind: 'local_file', path },
            preset_id: 'short_form_retention',
            enable_zoom_rescore: false,
          }),
        }),
      );
    const first = await post();
    expect(first?.status).toBe(200);
    const plan = VideoCutPlanSchema.parse(await first?.json());
    expect(await (await post())?.json()).toEqual(plan);
    expect(fake.stats()).toEqual({ uploaded: 1, passes: 1, deleted: 1 });
    const mcp = new PersonalAssistantMcpServer(c, owner);
    expect(mcp.search(owner, { query: 'video.decision' }).actions).toHaveLength(4);
    const presets = await executeCliArgs(['video', 'presets', '--agent'], c, owner);
    expect(presets.stdout).toContain('fact.preset_count=4');
    const ruling = await executeCliArgs(
      [
        'video',
        'ruling',
        plan.plan_ref,
        '--rulings',
        JSON.stringify([{ segment_id: 'seg_1', action: 'keep', order_index: 0 }]),
        '--if-match',
        '1',
        '--json',
      ],
      c,
      owner,
    );
    expect(ruling.exitCode).toBe(0);
    expect(ruling.envelope?.data?.status).toBe('ready');
    const execution = await mcp.execute(owner, {
      action: 'video.decision.execute',
      params: { plan_ref: plan.plan_ref, target: 'fcpxml', confirmed: true },
      idempotency_key: 'xml-mcp',
    });
    expect(execution.data).toMatchObject({ status: 'succeeded', target: 'fcpxml' });
  } finally {
    upstream.mockRestore();
    c.dispose();
  }
}, 30000);
