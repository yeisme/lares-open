import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ControlPlane } from '../src/core.js';
import { createHttpHandler } from '../src/http/server.js';
import { mediaServiceFor } from '../src/media/index.js';
import { PaNativeRuntime, describeNonVisionRuntimeDegradation } from '../src/runtime/pa-native.js';
import { byokStore } from '../src/steward/byok-store.js';
import {
  MAX_VISION_IMAGE_BYTES,
  buildMultimodalUserContent,
  chatComplete,
  estimateTokens,
  isVisionCapableModel,
  type ResolvedMultimodalAttachment,
} from '../src/steward/llm.js';
import { stewardFor } from '../src/steward/service.js';
import { stewardStore } from '../src/steward/store.js';

const savedEnv = new Map<string, string | undefined>();
function setEnv(key: string, value: string | undefined) {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

const PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

beforeEach(() => {
  byokStore.reset();
  stewardStore.reset();
  setEnv('LARES_SKIP_OLLAMA_PROBE', '1');
  setEnv('HERMES_MODE', undefined);
  setEnv('PA_RUNTIME_CODEX', '0');
  for (const k of [
    'OPENAI_API_KEY',
    'DEEPSEEK_API_KEY',
    'OPENROUTER_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY',
    'LARES_LLM_API_KEY',
    'LARES_LLM_BASE_URL',
    'LARES_LLM_MODEL',
    'AIGORA_BASE_URL',
    'AIGORA_API_KEY',
    'LARES_AIGORA_BASE_URL',
    'LARES_AIGORA_API_KEY',
  ]) {
    setEnv(k, undefined);
  }
});

afterEach(() => {
  byokStore.reset();
  stewardStore.reset();
  for (const [k, v] of savedEnv.entries()) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  savedEnv.clear();
});

describe('Multimodal Vision passthrough & non-vision degradation', () => {
  test('enforces <=8MiB, max 4 images, safe audio/video/PDF metadata summaries, and multi-protocol wire formats', async () => {
    const attachments: ResolvedMultimodalAttachment[] = [
      { artifact_ref: 'art_img_1', title: 'shot-1.png', mime: 'image/png', size_bytes: PNG_1X1.byteLength, kind: 'image', bytes: PNG_1X1 },
      { artifact_ref: 'art_img_2', title: 'shot-2.jpg', mime: 'image/jpeg', size_bytes: 128, kind: 'image', bytes: PNG_1X1 },
      { artifact_ref: 'art_img_3', title: 'shot-3.webp', mime: 'image/webp', size_bytes: 128, kind: 'image', bytes: PNG_1X1 },
      { artifact_ref: 'art_img_4', title: 'shot-4.gif', mime: 'image/gif', size_bytes: 128, kind: 'image', bytes: PNG_1X1 },
      { artifact_ref: 'art_img_5', title: 'shot-5.png', mime: 'image/png', size_bytes: 128, kind: 'image', bytes: PNG_1X1 },
      { artifact_ref: 'art_img_big', title: 'huge.png', mime: 'image/png', size_bytes: MAX_VISION_IMAGE_BYTES + 1, kind: 'image', bytes: PNG_1X1 },
      {
        artifact_ref: 'art_audio_1',
        title: 'meeting-sk-secret1234567890.mp3',
        mime: 'audio/mpeg',
        size_bytes: 245_760,
        kind: 'audio',
        preview: { duration_ms: 12_500 },
      },
      {
        artifact_ref: 'art_video_1',
        title: 'demo.mp4',
        mime: 'video/mp4',
        size_bytes: 1_500_000,
        kind: 'video',
        preview: { width: 1280, height: 720, duration_ms: 8000 },
      },
      {
        artifact_ref: 'art_pdf_1',
        title: 'design-spec.pdf',
        mime: 'application/pdf',
        size_bytes: 512_000,
        kind: 'document',
        preview: { page_count: 14, excerpt: 'Architecture overview for Q4 launch' },
      },
    ];

    const built = buildMultimodalUserContent('请帮我对比这些设计稿并结合附件给出建议', attachments, {
      visionCapable: true,
    });

    expect(built.vision_degraded).toBe(false);
    expect(built.image_count).toBe(4);
    expect(built.skipped_images).toEqual([
      { artifact_ref: 'art_img_5', reason: 'limit_exceeded' },
      { artifact_ref: 'art_img_big', reason: 'too_large' },
    ]);
    expect(Array.isArray(built.content)).toBe(true);
    const parts = built.content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    expect(parts).toHaveLength(5); // 1 text + 4 image_url
    expect(parts[0]!.type).toBe('text');
    expect(parts[0]!.text).toContain('音频附件');
    expect(parts[0]!.text).toContain('视频附件');
    expect(parts[0]!.text).toContain('PDF 文档附件');
    expect(parts[0]!.text).not.toContain('sk-secret1234567890');
    expect(parts[1]!.type).toBe('image_url');
    expect(parts[1]!.image_url?.url.startsWith('data:image/png;base64,')).toBe(true);

    // Token estimator accounts for multimodal parts without blowing up on base64 length
    const est = estimateTokens([{ role: 'user', content: built.content }]);
    expect(est).toBeGreaterThan(1024);
    expect(est).toBeLessThan(5000);

    // Verify OpenAI / Aigora wire payload sends image_url blocks verbatim
    let openAiBody: Record<string, unknown> | undefined;
    const outOpenAi = await chatComplete(
      { base_url: 'https://aigora.example/v1', api_key: 'sk-test-aigora', model: 'aigora/gpt-4o' },
      [{ role: 'user', content: built.content }],
      {
        max_tokens: 100,
        fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
          openAiBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return new Response(JSON.stringify({ choices: [{ message: { content: '视觉分析完成' } }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }) as unknown as typeof fetch,
      },
    );
    expect(outOpenAi.kind).toBe('ok');
    const sentMessages = openAiBody?.messages as Array<{ content: unknown }>;
    expect(Array.isArray(sentMessages[0]!.content)).toBe(true);

    // Verify Anthropic native wire payload translates image_url data URLs to base64 image blocks
    let anthropicBody: Record<string, unknown> | undefined;
    const outAnthropic = await chatComplete(
      { base_url: 'https://api.anthropic.com/v1', api_key: 'sk-ant-test', model: 'claude-sonnet-4-5', protocol: 'anthropic' },
      [{ role: 'user', content: built.content }],
      {
        max_tokens: 100,
        fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
          anthropicBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return new Response(JSON.stringify({ content: [{ type: 'text', text: 'Anthropic OK' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }) as unknown as typeof fetch,
      },
    );
    expect(outAnthropic.kind).toBe('ok');
    const antMsg = (anthropicBody?.messages as Array<{ content: Array<{ type: string; source?: { type: string; media_type: string } }> }>)[0]!;
    expect(antMsg.content.some((b) => b.type === 'image' && b.source?.type === 'base64' && b.source.media_type === 'image/png')).toBe(true);

    // Verify Google Gemini native wire payload translates image_url data URLs to inlineData parts
    let googleBody: Record<string, unknown> | undefined;
    const outGoogle = await chatComplete(
      { base_url: 'https://generativelanguage.googleapis.com/v1beta', api_key: 'g-key', model: 'gemini-2.5-flash', protocol: 'google' },
      [{ role: 'user', content: built.content }],
      {
        max_tokens: 100,
        fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
          googleBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return new Response(
            JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Gemini OK' }] } }] }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }) as unknown as typeof fetch,
      },
    );
    expect(outGoogle.kind).toBe('ok');
    const gParts = (googleBody?.contents as Array<{ parts: Array<{ inlineData?: { mimeType: string } }> }>)[0]!.parts;
    expect(gParts.some((p) => p.inlineData?.mimeType === 'image/png')).toBe(true);
  });

  test('ControlPlane -> PaNativeRuntime -> StewardService passes uploaded image as Vision image_url and degrades transparently on non-vision model', async () => {
    const control = new ControlPlane();
    const owner = 'alice';
    const { bot } = control.createBot(owner, { display_name: '视觉助手', job: 'research' }, 'vision-bot-1');

    const imgArt = control.artifacts.upload(owner, {
      bytes: PNG_1X1,
      mime: 'image/png',
      title: 'ui-mockup.png',
    });
    const audioArt = control.artifacts.createArtifact(owner, {
      kind: 'audio',
      title: 'voice-memo.mp3',
      mime: 'audio/mpeg',
      size_bytes: 32_000,
      sensitivity: 'private',
      preview: { duration_ms: 4200 },
      content: { text: 'audio-placeholder' },
    });

    // 1. Vision-capable Aigora gateway
    byokStore.upsert(owner, 'openai', {
      base_url: 'https://aigora.gateway.local/v1',
      api_key: 'sk-aigora-vision-1234',
      model: 'gpt-4o',
      enabled: true,
    });
    control.updateBot(owner, bot.bot_ref, { runtime_ref: 'rt_pa_native', model_override: { provider_id: 'openai', model: 'gpt-4o' } }, '1');

    let capturedPayload: Record<string, unknown> | undefined;
    stewardFor(control).fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      capturedPayload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '已看到 ui-mockup.png 截图，布局清晰。' } }],
          usage: { prompt_tokens: 300, completion_tokens: 20, total_tokens: 320 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    control.sendBotMessage(owner, bot.bot_ref, { body: '请评审这张截图和语音', attachments: [imgArt.artifact_ref, audioArt.artifact_ref] }, 'msg-vision-1');
    await control.flushReplies();

    const sentMsgs = capturedPayload?.messages as Array<{ role: string; content: unknown }>;
    const lastUser = sentMsgs[sentMsgs.length - 1]!;
    expect(Array.isArray(lastUser.content)).toBe(true);
    const blocks = lastUser.content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    expect(blocks.some((b) => b.type === 'image_url' && b.image_url?.url.startsWith('data:image/png;base64,'))).toBe(true);
    expect(blocks[0]!.text).toContain('音频附件');

    // 2. Non-vision model (deepseek-chat) transparently degrades without sending image_url
    expect(isVisionCapableModel({ base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' })).toBe(false);
    byokStore.upsert(owner, 'deepseek', {
      base_url: 'https://api.deepseek.com/v1',
      api_key: 'sk-ds-1234',
      model: 'deepseek-chat',
      enabled: true,
    });
    control.updateBot(owner, bot.bot_ref, { model_override: { provider_id: 'deepseek', model: 'deepseek-chat' } }, '2');

    let degradedPayload: Record<string, unknown> | undefined;
    stewardFor(control).fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      degradedPayload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '我已按元数据摘要给出文字建议。' } }],
          usage: { prompt_tokens: 60, completion_tokens: 18, total_tokens: 78 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    control.sendBotMessage(owner, bot.bot_ref, { body: '再帮我看下这张图', attachments: [imgArt.artifact_ref] }, 'msg-vision-2');
    await control.flushReplies();

    const degradedMsgs = degradedPayload?.messages as Array<{ role: string; content: unknown }>;
    const degradedUser = degradedMsgs[degradedMsgs.length - 1]!;
    expect(typeof degradedUser.content).toBe('string');
    expect(String(degradedUser.content)).toContain('不支持原生视觉输入');

    const botReplies = control.listBotMessages(owner, bot.bot_ref).messages.filter((m) => m.author.kind === 'bot');
    expect(botReplies[botReplies.length - 1]!.body).toContain('不支持原生视觉输入');

    // 3. Offline PaNativeRuntime without LLM transparently notifies degradation
    const offlineRuntime = new PaNativeRuntime();
    const offlineOut = await offlineRuntime.runTurn('bot:offline', '看看截图', {
      owner,
      attachments: [
        { artifact_ref: 'art_off_1', title: 'err.png', mime: 'image/png', size_bytes: PNG_1X1.byteLength, kind: 'image', bytes: PNG_1X1 },
      ],
    });
    expect(offlineOut.status).toBe('done');
    if (offlineOut.status === 'done') {
      expect(offlineOut.reply).toContain('不支持原生视觉输入');
    }
    expect(describeNonVisionRuntimeDegradation('rt_codex', [{ artifact_ref: 'art_x', title: 'a.png', mime: 'image/png', size_bytes: 100, kind: 'image' }])).toContain('rt_codex');

    control.dispose();
  });
});

describe('Aigora unified media model routing (image/video/TTS/STT + OAuth hook + reconcile)', () => {
  test('routes image, video_t2v, audio_tts, and audio_stt through Aigora with URL+Key and OAuth hook, auto-archiving into artifacts', async () => {
    const control = new ControlPlane();
    const owner = 'alice';
    const svc = mediaServiceFor(control);

    const calls: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
    svc.configureAigoraGateway({
      baseUrl: 'https://aigora.example',
      apiKey: 'sk-aigora-media-key',
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        calls.push({ url, auth: headers.get('authorization'), body });
        if (url.endsWith('/v1/images/generations')) {
          return new Response(JSON.stringify({ id: 'op_img_1', data: [{ url: 'https://cdn.aigora.example/img1.png' }] }), { status: 200 });
        }
        if (url.endsWith('/v1/videos/generations')) {
          return new Response(JSON.stringify({ operation_ref: 'op_vid_1', video_url: 'https://cdn.aigora.example/vid1.mp4' }), { status: 200 });
        }
        if (url.endsWith('/v1/audio/speech')) {
          return new Response(JSON.stringify({ operation_ref: 'op_tts_1', audio_url: 'https://cdn.aigora.example/tts1.mp3' }), { status: 200 });
        }
        if (url.endsWith('/v1/audio/transcriptions')) {
          return new Response(JSON.stringify({ operation_ref: 'op_stt_1', text: '今天下午三点同步 M2 里程碑。' }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      }) as unknown as typeof fetch,
    });

    // 1. Image via Aigora URL+Key
    const imgRes = (await svc.submitJob(owner, 'aigora-img-1', {
      kind: 'image',
      route: 'aigora_gateway',
      model_ref: 'aigora/flux-pro',
      prompt: '赛博朋克风格的城市夜景',
    })) as { job: { status: string; route: string; artifact_refs: string[] } };
    expect(imgRes.job.status).toBe('succeeded');
    expect(imgRes.job.route).toBe('aigora_gateway');
    expect(imgRes.job.artifact_refs).toHaveLength(1);
    expect(control.store.artifacts.get(imgRes.job.artifact_refs[0]!)?.kind).toBe('image');
    expect(calls[0]!.url).toBe('https://aigora.example/v1/images/generations');
    expect(calls[0]!.auth).toBe('Bearer sk-aigora-media-key');

    // 2. Switch to OAuth token provider extension hook for TTS + STT + Video
    svc.setAigoraOAuthTokenProvider(async ({ operation }) => ({
      access_token: `oauth_tok_${operation}_xyz`,
      token_type: 'Bearer',
    }));

    const ttsRes = (await svc.submitJob(owner, 'aigora-tts-1', {
      kind: 'audio_tts',
      route: 'aigora_gateway',
      model_ref: 'aigora/tts-1-hd',
      prompt: '欢迎使用 Lares 多模态引擎',
      voice_ref: 'nova',
      audio_format: 'mp3',
    })) as { job: { status: string; route: string; artifact_refs: string[] } };
    expect(ttsRes.job.status).toBe('succeeded');
    expect(ttsRes.job.route).toBe('aigora_gateway');
    expect(control.store.artifacts.get(ttsRes.job.artifact_refs[0]!)?.kind).toBe('audio');
    expect(calls[1]!.url).toBe('https://aigora.example/v1/audio/speech');
    expect(calls[1]!.auth).toBe('Bearer oauth_tok_submit_xyz');

    const sttRes = (await svc.submitJob(owner, 'aigora-stt-1', {
      kind: 'audio_stt',
      prompt: '会议录音转写',
      reference_uris: [ttsRes.job.artifact_refs[0]!],
    })) as { job: { status: string; route: string; transcript?: string; artifact_refs: string[] } };
    expect(sttRes.job.status).toBe('succeeded');
    expect(sttRes.job.route).toBe('aigora_gateway');
    expect(sttRes.job.transcript).toBe('今天下午三点同步 M2 里程碑。');
    const sttArtifact = control.store.artifacts.get(sttRes.job.artifact_refs[0]!);
    expect(sttArtifact?.kind).toBe('document');
    expect(sttArtifact?.preview.excerpt).toContain('M2 里程碑');
    expect(calls[2]!.url).toBe('https://aigora.example/v1/audio/transcriptions');

    const vidRes = (await svc.submitJob(owner, 'aigora-vid-1', {
      kind: 'video_t2v',
      prompt: '航拍晨雾山谷',
      duration_s: 5,
      resolution: '720p',
    })) as { job: { status: string; route: string; artifact_refs: string[] } };
    expect(vidRes.job.status).toBe('succeeded');
    expect(control.store.artifacts.get(vidRes.job.artifact_refs[0]!)?.kind).toBe('video');
    expect(calls[3]!.url).toBe('https://aigora.example/v1/videos/generations');

    control.dispose();
  });

  test('unknown outcome on Aigora 503 blocks blind resubmit (409) and settles via reconcileJob', async () => {
    const control = new ControlPlane();
    const owner = 'alice';
    const svc = mediaServiceFor(control);
    let submitCalls = 0;

    svc.configureAigoraGateway({
      baseUrl: 'https://aigora.example',
      apiKey: 'sk-aigora-media-key',
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'POST') {
          submitCalls += 1;
          return new Response(JSON.stringify({ upstream_op_ref: 'op_uncertain_99' }), { status: 503 });
        }
        if (url.includes('/v1/media/operations/op_uncertain_99')) {
          return new Response(
            JSON.stringify({
              status: 'succeeded',
              upstream_op_ref: 'op_uncertain_99',
              external_uris: ['https://cdn.aigora.example/recovered.png'],
            }),
            { status: 200 },
          );
        }
        return new Response('not found', { status: 404 });
      }) as unknown as typeof fetch,
    });

    const res = (await svc.submitJob(owner, 'aigora-unk-1', {
      kind: 'image',
      route: 'aigora_gateway',
      prompt: '容灾对账测试图',
    })) as { job: { job_ref: string; status: string; reconcile_required: boolean; artifact_refs: string[] } };

    // Must not blindly retry: exactly 1 submit call, status unknown
    expect(submitCalls).toBe(1);
    expect(res.job.status).toBe('unknown');
    expect(res.job.reconcile_required).toBe(true);
    expect(res.job.artifact_refs).toHaveLength(0);

    // Duplicate resubmit before reconcile must be rejected with 409 reconcile_required
    await expect(
      svc.submitJob(owner, 'aigora-unk-2', {
        kind: 'image',
        route: 'aigora_gateway',
        prompt: '容灾对账测试图',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'reconcile_required' });

    // Reconcile probes upstream and auto-archives the recovered artifact
    const reconciled = (await svc.reconcileJob(owner, res.job.job_ref)) as {
      reconciled: boolean;
      resolution: string;
      job: { status: string; reconcile_required: boolean; artifact_refs: string[] };
    };
    expect(reconciled.reconciled).toBe(true);
    expect(reconciled.resolution).toBe('settled_succeeded');
    expect(reconciled.job.status).toBe('succeeded');
    expect(reconciled.job.reconcile_required).toBe(false);
    expect(reconciled.job.artifact_refs).toHaveLength(1);
    expect(control.store.artifacts.get(reconciled.job.artifact_refs[0]!)?.preview.url).toBe(
      'https://cdn.aigora.example/recovered.png',
    );

    control.dispose();
  });
});

describe('POST /v1/steward/form-assist dynamic schema support', () => {
  const dynamicSchema = [
    { key: 'project_name', label: '项目名称', type: 'string', required: true },
    {
      key: 'environment',
      label: '部署环境',
      type: 'enum',
      required: true,
      options: [
        { value: 'staging', label: '预发环境' },
        { value: 'production', label: '生产环境' },
      ],
    },
    { key: 'replicas', label: '副本数', type: 'number', required: false, min: 1, max: 16 },
    { key: 'auto_rollback', label: '自动回滚', type: 'boolean', required: false },
    { key: 'owner_email', label: '负责人邮箱', type: 'string', required: true },
  ];

  test('offline deterministic parser fills matching schema fields and returns missing_questions for required gaps', async () => {
    const control = new ControlPlane();
    const handler = createHttpHandler(control);

    const res = await handler(
      new Request('http://localhost/v1/steward/form-assist', {
        method: 'POST',
        headers: { 'x-user-ref': 'alice', 'content-type': 'application/json' },
        body: JSON.stringify({
          schema: dynamicSchema,
          current: {},
          prompt: '项目名称：Lares 发布流水线，部署到生产环境，副本数 4，开启自动回滚',
        }),
      }),
    );

    expect(res?.status).toBe(200);
    const data = (await res!.json()) as {
      reply: string;
      patch: Record<string, unknown>;
      missing_questions: Array<{ field: string; question: string; required: boolean }>;
      summary: string[];
      source: string;
    };
    expect(data.source).toBe('local_deterministic');
    expect(data.patch).toMatchObject({
      project_name: 'Lares 发布流水线',
      environment: 'production',
      replicas: 4,
      auto_rollback: true,
    });
    expect(data.missing_questions).toHaveLength(1);
    expect(data.missing_questions[0]!.field).toBe('owner_email');
    expect(data.missing_questions[0]!.required).toBe(true);
    expect(data.summary.length).toBeGreaterThanOrEqual(4);

    control.dispose();
  });

  test('routes to available LLM gateway first, sanitizes patch against schema, and respects 423 device lock', async () => {
    const control = new ControlPlane();
    const handler = createHttpHandler(control);

    byokStore.upsert('alice', 'openai', {
      base_url: 'https://router.example/v1',
      api_key: 'sk-router-1234',
      model: 'gpt-4o-mini',
      router_chat: 'gpt-4o-mini',
      enabled: true,
    });

    stewardFor(control).fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  reply: '已为你填充发布表单，还需确认部署环境。',
                  patch: {
                    project_name: 'MuWeave',
                    replicas: 99, // clamped to max=16
                    unknown_field: 'should_be_stripped',
                    owner_email: 'ops@example.com',
                  },
                  missing_questions: [
                    { field: 'environment', question: '请选择目标部署环境', required: true },
                  ],
                  summary: ['项目名称设为 MuWeave', '副本数调整为 16'],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch;

    const res = await handler(
      new Request('http://localhost/v1/steward/form-assist', {
        method: 'POST',
        headers: { 'x-user-ref': 'alice', 'content-type': 'application/json' },
        body: JSON.stringify({
          schema: {
            type: 'object',
            required: ['project_name', 'environment', 'owner_email'],
            properties: {
              project_name: { type: 'string', title: '项目名称' },
              environment: { type: 'string', title: '部署环境', enum: ['staging', 'production'] },
              replicas: { type: 'number', title: '副本数', minimum: 1, maximum: 16 },
              owner_email: { type: 'string', title: '负责人邮箱' },
            },
          },
          current: {},
          prompt: '帮我配置 MuWeave 发布，邮箱 ops@example.com',
        }),
      }),
    );

    expect(res?.status).toBe(200);
    const data = (await res!.json()) as {
      reply: string;
      patch: Record<string, unknown>;
      missing_questions: Array<{ field: string; options?: Array<{ value: string; label: string }> }>;
      summary: string[];
      source: string;
      model?: string;
    };
    expect(data.source).toBe('llm_router');
    expect(data.model).toBe('gpt-4o-mini');
    expect(data.patch).toEqual({
      project_name: 'MuWeave',
      replicas: 16,
      owner_email: 'ops@example.com',
    });
    expect(data.patch).not.toHaveProperty('unknown_field');
    expect(data.missing_questions).toHaveLength(1);
    expect(data.missing_questions[0]!.field).toBe('environment');
    expect(data.missing_questions[0]!.options?.map((o) => o.value)).toEqual(['staging', 'production']);

    // 423 fail-closed when locked
    control.store.deviceLocked.set('alice', true);
    const lockedRes = await handler(
      new Request('http://localhost/v1/steward/form-assist', {
        method: 'POST',
        headers: { 'x-user-ref': 'alice', 'content-type': 'application/json' },
        body: JSON.stringify({ schema: dynamicSchema, prompt: 'test' }),
      }),
    );
    expect(lockedRes?.status).toBe(423);

    control.dispose();
  });
});
