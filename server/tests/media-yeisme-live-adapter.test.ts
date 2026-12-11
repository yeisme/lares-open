import { verticalModuleFlag } from './helpers/vertical-modules.js';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  LARES_MEDIA_KINDS,
  LARES_MEDIA_ROUTES,
  LARES_QUOTE_OPERATIONS,
  normalizeMediaJob,
} from '../../packages/contracts/src/lares-v4.js';
import { commerceHub } from '../src/commerce/index.js';
import { ControlPlane, createServer } from '../src/core.js';
import { mcpClientFor } from '../src/http/server.js';
import {
  createYeismeLiveMediaAdapter,
  mediaServiceFor,
  type MediaJobRecord,
} from '../src/media/index.js';
import {
  ALL_MCP_CLIENT_PRESETS,
  MCP_CLIENT_PRESET_IDS,
  YEISME_MCP_PRESETS,
  YEISME_MCP_PRESET_IDS,
} from '../src/runtime/mcp-client.js';
import {
  NATIVE_AGENT_TOOLS,
  executeNativeTool,
  getNativeToolSpec,
} from '../src/runtime/native-tools.js';

const savedEnv = new Map<string, string | undefined>();
function setEnv(key: string, value: string | undefined) {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(() => {
  for (const [k, v] of savedEnv.entries()) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  savedEnv.clear();
});

function createJsonRpcFetchMock(handlers: {
  toolsByUrl: Record<string, Array<{ name: string; description: string; inputSchema?: Record<string, unknown> }>>;
  onCallTool: (url: string, toolName: string, args: Record<string, unknown>, headers: Record<string, string>) => Promise<{
    status?: number;
    result?: unknown;
    error?: { code: number; message: string };
    throwErr?: Error;
  }>;
}): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      id?: number;
      method: string;
      params?: { name?: string; arguments?: Record<string, unknown> };
    };
    const headers = (init?.headers ?? {}) as Record<string, string>;

    if (body.method === 'initialize') {
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05', capabilities: {} } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (body.method === 'notifications/initialized') {
      return new Response(null, { status: 204 });
    }
    if (body.method === 'tools/list') {
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: handlers.toolsByUrl[url] ?? [] } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (body.method === 'tools/call') {
      const out = await handlers.onCallTool(
        url,
        String(body.params?.name ?? ''),
        (body.params?.arguments ?? {}) as Record<string, unknown>,
        headers,
      );
      if (out.throwErr) throw out.throwErr;
      if (out.status && out.status >= 400) {
        return new Response(out.error?.message ?? `HTTP ${out.status}`, { status: out.status });
      }
      if (out.error) {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: out.error }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: out.result ?? {} }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('Method Not Found', { status: 404 });
  }) as unknown as typeof fetch;
}

describe('Wave 15C: Yeisme MCP Presets, Audio Contracts, Live Media Adapter & Native Media Tools', () => {
  test('extends contracts & commerce pricing for audio_tts/audio_sfx and sonora route', () => {
    expect(LARES_MEDIA_KINDS).toContain('audio_tts');
    expect(LARES_MEDIA_KINDS).toContain('audio_sfx');
    expect(LARES_MEDIA_ROUTES).toContain('sonora');
    expect(LARES_QUOTE_OPERATIONS).toContain('audio_tts');
    expect(LARES_QUOTE_OPERATIONS).toContain('audio_sfx');

    const normalized = normalizeMediaJob({
      job_ref: 'mjob_aud_1',
      kind: 'audio_tts',
      route: 'sonora',
      voice_ref: 'zh_female_warm',
      audio_format: 'wav',
      prompt: '欢迎来到漫剧工坊',
    });
    expect(normalized.kind).toBe('audio_tts');
    expect(normalized.route).toBe('sonora');
    expect(normalized.voice_ref).toBe('zh_female_warm');
    expect(normalized.audio_format).toBe('wav');

    const cp = new ControlPlane();
    const { commerce } = commerceHub(cp);
    commerce.configureEntitlement('yeisme', { billing_mode: 'managed_cloud', tier: 'plus' });
    const ttsQuote = commerce.quote('yeisme', { operation: 'audio_tts', quality: 'high', lane: 'fast' });
    const sfxQuote = commerce.quote('yeisme', { operation: 'audio_sfx', quality: 'high', lane: 'off_peak' });
    expect(ttsQuote.fast_credits).toBe(6);
    expect(ttsQuote.effective_credits).toBe(6);
    expect(sfxQuote.fast_credits).toBe(5);
    expect(sfxQuote.off_peak_credits).toBe(3);
  });

  test('exports Yeisme MCP presets alongside general presets and supports createPresetServer URL/header overrides', () => {
    expect([...MCP_CLIENT_PRESET_IDS]).toEqual(['playwright', 'filesystem', 'github', 'sqlite', 'fetch']);
    expect([...YEISME_MCP_PRESET_IDS]).toEqual([
      'yeisme-unified-mcp',
      'eikona',
      'sonora',
      'scaena',
      'auctra',
      'anatomia',
    ]);
    for (const id of YEISME_MCP_PRESET_IDS) {
      const spec = YEISME_MCP_PRESETS[id];
      expect(spec.category).toBe('yeisme');
      expect(spec.transport).toBe('http');
      expect(spec.default_url).toMatch(/^http:\/\/10\.10\.1\.101:\d+\/mcp$/);
      expect(ALL_MCP_CLIENT_PRESETS[id]).toEqual(spec);
    }

    const cp = new ControlPlane();
    const mgr = mcpClientFor(cp);
    const custom = mgr.createPresetServer('yeisme', 'sonora', {
      url: 'http://10.10.1.101:28980/mcp',
      headers: { Authorization: 'Bearer secret-yeisme-tok' },
    });
    expect(custom.preset_id).toBe('sonora');
    expect(custom.transport).toBe('http');
    expect(custom.url).toBe('http://10.10.1.101:28980/mcp');
    expect(custom.has_header_keys).toBe(true);
    expect(custom.header_keys).toEqual(['Authorization']);
    expect(JSON.stringify(custom)).not.toContain('secret-yeisme-tok');
    expect(mgr.listPresets('yeisme').length).toBe(6);
  });

  test('routes Eikona image, Sonora audio_tts/audio_sfx, and Scaena video through connected Yeisme MCP callTool', async () => {
    const calls: Array<{ url: string; tool: string; args: Record<string, unknown>; auth?: string }> = [];
    const cp = new ControlPlane();
    const mgr = mcpClientFor(cp);
    mgr.fetchImpl = createJsonRpcFetchMock({
      toolsByUrl: {
        'http://10.10.1.101:18977/mcp': [{ name: 'eikona_generate', description: 'Generate image via Eikona' }],
        'http://10.10.1.101:18980/mcp': [
          { name: 'sonora_tts', description: 'Synthesize speech' },
          { name: 'sonora_sfx', description: 'Synthesize sound effect' },
        ],
        'http://10.10.1.101:18979/mcp': [{ name: 'scaena_generate', description: 'Generate shot video' }],
      },
      async onCallTool(url, toolName, args, headers) {
        calls.push({ url, tool: toolName, args, auth: headers.Authorization });
        if (toolName === 'eikona_generate') {
          return {
            result: {
              content: [{ type: 'text', text: JSON.stringify({ upstream_op_ref: 'eik_op_1', external_uris: ['eikona://artifact/img_1'] }) }],
            },
          };
        }
        if (toolName === 'sonora_tts') {
          return {
            result: {
              content: [{ type: 'text', text: JSON.stringify({ upstream_op_ref: 'son_tts_1', external_uri: 'sonora://audio/tts_1.wav' }) }],
            },
          };
        }
        if (toolName === 'sonora_sfx') {
          return {
            result: {
              content: [{ type: 'text', text: JSON.stringify({ upstream_op_ref: 'son_sfx_1', external_uri: 'sonora://audio/sfx_1.mp3' }) }],
            },
          };
        }
        return {
          result: {
            content: [{ type: 'text', text: JSON.stringify({ upstream_op_ref: 'sca_op_1', external_uri: 'scaena://shot-video/shot_1' }) }],
          },
        };
      },
    });

    for (const id of ['eikona', 'sonora', 'scaena'] as const) {
      mgr.createPresetServer('yeisme', id, { headers: { Authorization: 'Bearer tok-1234' } });
      const probed = await mgr.probeAndListTools('yeisme', id, 3000);
      expect(probed.ok).toBe(true);
    }

    const svc = mediaServiceFor(cp);

    const imgRes = await svc.submitJob('yeisme', 'k_live_img', {
      kind: 'image',
      prompt: '赛博霓虹街道雨夜海报',
      aspect_ratio: '16:9',
      reference_uris: ['eikona://artifact/anchor_01'],
    });
    const imgJob = imgRes.job as MediaJobRecord;
    expect(imgJob.status).toBe('succeeded');
    expect(imgJob.route).toBe('eikona');
    expect(imgJob.candidates[0]?.external_uri).toBe('eikona://artifact/img_1');

    const ttsRes = await svc.submitJob('yeisme', 'k_live_tts', {
      kind: 'audio_tts',
      prompt: '夜色已深，准备出发。',
      voice_ref: 'zh_narrator_pro',
      audio_format: 'wav',
      reference_uris: ['sonora://voice/ref_01'],
    });
    const ttsJob = ttsRes.job as MediaJobRecord;
    expect(ttsJob.status).toBe('succeeded');
    expect(ttsJob.route).toBe('sonora');
    expect(ttsJob.voice_ref).toBe('zh_narrator_pro');
    expect(ttsJob.audio_format).toBe('wav');
    expect(cp.artifacts.require('yeisme', ttsJob.artifact_refs[0]!).mime).toBe('audio/wav');

    const sfxRes = await svc.submitJob('yeisme', 'k_live_sfx', {
      kind: 'audio_sfx',
      prompt: '雨滴敲打玻璃窗与远雷',
    });
    const sfxJob = sfxRes.job as MediaJobRecord;
    expect(sfxJob.status).toBe('succeeded');
    expect(cp.artifacts.require('yeisme', sfxJob.artifact_refs[0]!).mime).toBe('audio/mpeg');

    const vidRes = await svc.submitJob('yeisme', 'k_live_vid', {
      kind: 'video_i2v',
      route: 'scaena_shot',
      prompt: '镜头缓缓推近女主侧脸',
      confirmed: true,
      reference_uris: ['eikona://artifact/anchor_01'],
      scaena_binding: {
        project_ref: 'proj_1',
        episode_ref: 'ep_1',
        shot_ref: 'shot_1',
        character_anchor_refs: ['eikona://artifact/anchor_01'],
      },
    });
    const vidJob = vidRes.job as MediaJobRecord;
    expect(vidJob.status).toBe('succeeded');
    expect(vidJob.route).toBe('scaena_shot');

    expect(calls.map((c) => c.tool)).toEqual(['eikona_generate', 'sonora_tts', 'sonora_sfx', 'scaena_generate']);
    expect(calls[0]?.args.idempotency_key).toBe(imgJob.job_ref);
    expect(calls[1]?.args.voice_ref).toBe('zh_narrator_pro');
  });

  test('falls back to local CLI via EcosystemDelegatorHub when MCP is absent, and fails closed with OWNER_UNAVAILABLE when neither is available', async () => {
    const cp = new ControlPlane();
    const cliCalls: string[][] = [];
    const cliAdapter = createYeismeLiveMediaAdapter(cp, {
      hasCli: (bin) => bin === 'eikona' || bin === 'sonora' || bin === 'scaena',
      runCommand: async (argv) => {
        cliCalls.push(argv);
        if (argv[0] === 'eikona') {
          return { code: 0, stdout: JSON.stringify({ facts: { run_id: 'cli_img_1', receipt_ref: 'rcpt_cli_img' } }) };
        }
        if (argv[0] === 'sonora') {
          return { code: 0, stdout: JSON.stringify({ facts: { artifact_ref: 'son_cli_aud_1', receipt_ref: 'rcpt_cli_son' } }) };
        }
        return { code: 0, stdout: JSON.stringify({ facts: { artifact_ref: 'sca_cli_vid_1', receipt_ref: 'rcpt_cli_sca' } }) };
      },
    });

    const svc = mediaServiceFor(cp);
    svc.adapter = cliAdapter;

    const img = (await svc.submitJob('yeisme', 'k_cli_img', { kind: 'image', prompt: 'CLI 海报生成' })).job as MediaJobRecord;
    expect(img.status).toBe('succeeded');
    expect(img.candidates[0]?.external_uri).toBe('eikona://artifact/cli_img_1');

    const tts = (await svc.submitJob('yeisme', 'k_cli_tts', { kind: 'audio_tts', prompt: 'CLI 配音' })).job as MediaJobRecord;
    expect(tts.status).toBe('succeeded');
    expect(tts.candidates[0]?.external_uri).toBe('sonora://audio/son_cli_aud_1');

    const vid = (await svc.submitJob('yeisme', 'k_cli_vid', { kind: 'video_t2v', prompt: 'CLI 视频' })).job as MediaJobRecord;
    expect(vid.status).toBe('succeeded');
    expect(cliCalls.map((c) => c[0])).toEqual(['eikona', 'sonora', 'scaena']);

    // Neither MCP nor CLI available -> OWNER_UNAVAILABLE (Fail-Closed)
    const cpNone = new ControlPlane();
    const svcNone = mediaServiceFor(cpNone);
    svcNone.adapter = createYeismeLiveMediaAdapter(cpNone, { hasCli: () => false });
    const unavailable = (
      await svcNone.submitJob('yeisme', 'k_fail_closed', { kind: 'audio_tts', prompt: '没有服务的音频请求' })
    ).job as MediaJobRecord;
    expect(unavailable.status).toBe('failed');
    expect(unavailable.error_code).toBe('OWNER_UNAVAILABLE');

    // LARES_MEDIA_LIVE=1 automatically engages YeismeLiveMediaAdapter on default mediaServiceFor
    setEnv('LARES_MEDIA_LIVE', '1');
    const cpEnvLive = new ControlPlane();
    const mgrEnv = mcpClientFor(cpEnvLive);
    mgrEnv.fetchImpl = createJsonRpcFetchMock({
      toolsByUrl: { 'http://10.10.1.101:18977/mcp': [{ name: 'eikona_generate', description: 'Gen' }] },
      async onCallTool() {
        return { result: { content: [{ type: 'text', text: JSON.stringify({ upstream_op_ref: 'env_live_1', external_uris: ['eikona://artifact/env_1'] }) }] } };
      },
    });
    mgrEnv.createPresetServer('yeisme', 'eikona');
    await mgrEnv.probeAndListTools('yeisme', 'eikona', 3000);
    const envLiveJob = (await mediaServiceFor(cpEnvLive).submitJob('yeisme', 'k_env_live', { kind: 'image', prompt: 'live env test' })).job as MediaJobRecord;
    expect(envLiveJob.status).toBe('succeeded');
    expect(envLiveJob.candidates[0]?.external_uri).toBe('eikona://artifact/env_1');
  });

  test('maps MCP timeout/5xx to unknown (reconcile_required: true) and reconciles via read-only probe without re-submitting', async () => {
    const calledTools: string[] = [];
    let submitAttempts = 0;
    const cp = new ControlPlane();
    const mgr = mcpClientFor(cp);
    mgr.fetchImpl = createJsonRpcFetchMock({
      toolsByUrl: {
        'http://10.10.1.101:18977/mcp': [
          { name: 'eikona_generate', description: 'Generate image' },
          { name: 'eikona_status', description: 'Read job status' },
        ],
      },
      async onCallTool(_url, toolName) {
        calledTools.push(toolName);
        if (toolName === 'eikona_generate') {
          submitAttempts += 1;
          return { status: 503, error: { code: -32000, message: 'HTTP 503 upstream gateway timeout' } };
        }
        return {
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  status: 'succeeded',
                  upstream_op_ref: 'eik_recovered_99',
                  external_uris: ['eikona://artifact/recovered_99'],
                }),
              },
            ],
          },
        };
      },
    });
    mgr.createPresetServer('yeisme', 'eikona');
    await mgr.probeAndListTools('yeisme', 'eikona', 3000);

    const svc = mediaServiceFor(cp);
    const unk = (
      await svc.submitJob('yeisme', 'k_timeout_1', { kind: 'image', prompt: '超时对账测试图' })
    ).job as MediaJobRecord;
    expect(unk.status).toBe('unknown');
    expect(unk.reconcile_required).toBe(true);
    expect(submitAttempts).toBe(1);

    // Duplicate resubmit while unknown MUST be blocked (409 reconcile_required)
    await expect(
      svc.submitJob('yeisme', 'k_timeout_retry', { kind: 'image', prompt: '超时对账测试图' }),
    ).rejects.toThrow('reconcile it before re-submitting');

    // Reconcile invokes ONLY read-only status probe tool (never re-submits generation!)
    const reconciled = await svc.reconcileJob('yeisme', unk.job_ref);
    expect(reconciled.reconciled).toBe(true);
    expect(reconciled.resolution).toBe('settled_succeeded');
    expect((reconciled.job as MediaJobRecord).status).toBe('succeeded');
    expect(submitAttempts).toBe(1);
    expect(calledTools).toEqual(['eikona_generate', 'eikona_status']);
  });

  test('rejects local filesystem paths in reference_uris, enforces lock-screen HTTP 423, and exposes yeisme_tools_status + Tier 2 media native tools', async () => {
    using flag = verticalModuleFlag('1');
    const cp = new ControlPlane();
    const server = createServer(cp, 0, '127.0.0.1');
    const base = `http://127.0.0.1:${server.port}`;

    try {
      for (const badPath of ['/Users/yeisme/a.png', '~/Downloads/a.png', 'file:///tmp/a.png', 'C:\\temp\\a.png']) {
        const res = await fetch(`${base}/v1/media/jobs`, {
          method: 'POST',
          headers: { 'x-user-ref': 'yeisme', 'content-type': 'application/json', 'idempotency-key': `bad_${badPath}` },
          body: JSON.stringify({ kind: 'image', prompt: 'path guard', reference_uris: [badPath] }),
        });
        expect(res.status).toBe(400);
      }

      cp.store.deviceLocked.set('yeisme', true);
      const lockedRes = await fetch(`${base}/v1/media/jobs`, {
        method: 'POST',
        headers: { 'x-user-ref': 'yeisme', 'content-type': 'application/json', 'idempotency-key': 'locked_1' },
        body: JSON.stringify({ kind: 'audio_tts', prompt: 'locked test' }),
      });
      expect(lockedRes.status).toBe(423);
      cp.store.deviceLocked.set('yeisme', false);
    } finally {
      server.stop();
    }

    // Native tools registration & execution
    for (const id of ['yeisme_tools_status', 'media_generate_image', 'media_generate_video', 'media_generate_audio']) {
      expect(NATIVE_AGENT_TOOLS.some((t) => t.id === id)).toBe(true);
      expect(getNativeToolSpec(id)).toBeDefined();
    }
    expect(getNativeToolSpec('yeisme_tools_status')?.tier).toBe(0);
    expect(getNativeToolSpec('media_generate_image')?.tier).toBe(2);
    expect(getNativeToolSpec('media_generate_video')?.tier).toBe(2);
    expect(getNativeToolSpec('media_generate_audio')?.tier).toBe(2);

    const mgr = mcpClientFor(cp);
    mgr.fetchImpl = createJsonRpcFetchMock({
      toolsByUrl: {
        'http://10.10.1.101:18980/mcp': [{ name: 'sonora_tts', description: 'TTS' }],
      },
      async onCallTool() {
        return {
          result: {
            content: [{ type: 'text', text: JSON.stringify({ upstream_op_ref: 'son_native_1', external_uri: 'sonora://audio/native_1.mp3' }) }],
          },
        };
      },
    });
    mgr.createPresetServer('yeisme', 'sonora');
    await mgr.probeAndListTools('yeisme', 'sonora', 3000);

    const ctx = {
      control: cp,
      owner: 'yeisme',
      botRef: 'bot_media',
      threadKey: 'bot:bot_media',
    };
    const statusRes = await executeNativeTool(ctx, 'yeisme_tools_status', {});
    expect(statusRes.status).toBe('ok');
    const statusJson = JSON.parse(statusRes.content) as {
      mcp_servers: Array<{ id: string; state: string }>;
      readiness: { audio: boolean };
    };
    expect(statusJson.mcp_servers.find((s) => s.id === 'sonora')?.state).toBe('connected');
    expect(statusJson.readiness.audio).toBe(true);

    // Tier 2 gate without approval_digest
    let requestedDigest = '';
    const gatedRes = await executeNativeTool(
      {
        ...ctx,
        requestTier2Approval: (input) => {
          requestedDigest = input.payloadDigest;
          return { approvalRef: 'apr_media_1', runRef: 'run_media_1', intentRef: 'int_media_1' };
        },
      },
      'media_generate_audio',
      { kind: 'audio_tts', prompt: '旁白测试', voice_ref: 'zh_narrator' },
    );
    expect(gatedRes.status).toBe('approval_required');
    expect(requestedDigest.startsWith('sha256:')).toBe(true);

    // Approved digest execution succeeds
    const execRes = await executeNativeTool(ctx, 'media_generate_audio', {
      kind: 'audio_tts',
      prompt: '旁白测试',
      voice_ref: 'zh_narrator',
      confirmed: true,
      approval_digest: requestedDigest,
    });
    expect(execRes.status).toBe('ok');
    const execJson = JSON.parse(execRes.content) as { job: MediaJobRecord };
    expect(execJson.job.status).toBe('succeeded');
    expect(execJson.job.route).toBe('sonora');

    // Local path rejected even on native tool
    const badNative = await executeNativeTool(ctx, 'media_generate_image', {
      prompt: 'bad ref',
      reference_uris: ['/Users/alice/secret.png'],
    });
    expect(badNative.status).toBe('error');

    // Lock-screen blocks native media tool
    cp.store.deviceLocked.set('yeisme', true);
    const lockedNative = await executeNativeTool(ctx, 'media_generate_video', { prompt: 'locked vid' });
    expect(lockedNative.status).toBe('blocked');
  });
});
