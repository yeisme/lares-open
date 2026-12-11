/**
 * Multi-protocol LLM chat client supporting OpenAI-compatible (`/v1/chat/completions`),
 * native Anthropic Messages (`/v1/messages`), and native Google Gemini (`generateContent` / `streamGenerateContent?alt=sse`).
 * Outcome is three-valued: `failed` means the request certainly was not charged, `unknown` means it may
 * have been — callers must keep that spend as unknown, never as 0.
 */
export type LlmProtocol = 'openai' | 'anthropic' | 'google';
export type LlmTextContentPart = {
  type: 'text';
  text: string;
};
export type LlmImageUrlContentPart = {
  type: 'image_url';
  image_url: {
    url: string;
    detail?: 'auto' | 'low' | 'high';
  };
};
export type LlmContentPart = LlmTextContentPart | LlmImageUrlContentPart;
export type LlmMessageContent = string | LlmContentPart[];

export const VISION_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
export const MAX_VISION_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_VISION_IMAGES = 4;

export interface ResolvedMultimodalAttachment {
  artifact_ref: string;
  title: string;
  mime: string;
  size_bytes: number;
  kind: string;
  bytes?: Uint8Array;
  data_url?: string;
  preview?: {
    width?: number;
    height?: number;
    duration_ms?: number;
    excerpt?: string;
    page_count?: number;
  };
}

export interface MultimodalBuildResult {
  content: LlmMessageContent;
  image_count: number;
  skipped_images: Array<{
    artifact_ref: string;
    reason: 'unsupported_mime' | 'too_large' | 'limit_exceeded' | 'unreadable' | 'vision_unsupported';
  }>;
  metadata_summaries: string[];
  vision_degraded: boolean;
  degradation_notice?: string;
}

export type ChatMessageIn = { role: 'system' | 'user' | 'assistant'; content: LlmMessageContent };
export type LlmConfig = { base_url: string; api_key: string; model: string; protocol?: LlmProtocol; vision?: boolean };
export type LlmUsage = { prompt_tokens: number; completion_tokens: number; total_tokens: number };
export type LlmOutcome =
  | { kind: 'ok'; text: string; usage?: LlmUsage; latency_ms: number }
  | { kind: 'failed'; code: string; message: string }
  | { kind: 'unknown'; code: string; message: string };

export type LlmToolDefinition = {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type LlmToolCall = {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
};

export type ChatLoopMessage =
  | { role: 'system' | 'user'; content: LlmMessageContent }
  | { role: 'assistant'; content: string | null; tool_calls?: LlmToolCall[] }
  | { role: 'tool'; tool_call_id: string; name: string; content: string };

export type ToolTraceEntry = {
  turn: number;
  tool_call_id: string;
  name: string;
  args: Record<string, unknown>;
  status: 'ok' | 'blocked' | 'approval_required' | 'error';
  duration_ms: number;
  result_preview: string;
};

export type ToolExecutionResult = {
  status: 'ok' | 'blocked' | 'approval_required' | 'error';
  content: string;
  preview?: string;
};

export type ChatWithToolsOutcome =
  | { kind: 'ok'; text: string; usage?: LlmUsage; latency_ms: number; model: string; tool_trace: ToolTraceEntry[] }
  | { kind: 'failed'; code: string; message: string }
  | { kind: 'unknown'; code: string; message: string };

export type ChatStreamWithToolsOpts = {
  max_tokens?: number;
  max_turns?: number;
  timeout_ms?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  onToolStart?: (name: string, args: Record<string, unknown>, toolCallId: string) => void;
  onToolEnd?: (entry: ToolTraceEntry) => void;
  onToolTrace?: (entry: ToolTraceEntry) => void;
};

const NOT_SENT = new Set(['ECONNREFUSED', 'ConnectionRefused', 'ENOTFOUND', 'FailedToOpenSocket', 'EAI_AGAIN', 'ERR_INVALID_URL']);
const MAX_TOOL_TURNS_LIMIT = 6;
const ABORTED_UNKNOWN_MESSAGE = '已中止本次生成，已消费额度按未知态保守记账。';

/** Resolve wire protocol: explicit `cfg.protocol` wins, otherwise infer from `base_url`. */
export function resolveLlmProtocol(cfg: Pick<LlmConfig, 'base_url' | 'protocol'>): LlmProtocol {
  if (cfg.protocol === 'openai' || cfg.protocol === 'anthropic' || cfg.protocol === 'google') {
    return cfg.protocol;
  }
  const lower = cfg.base_url.toLowerCase();
  if (lower.includes('anthropic.com')) return 'anthropic';
  if (lower.includes('generativelanguage.googleapis.com')) return 'google';
  return 'openai';
}

export function chatUrl(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  return base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
}

export function anthropicChatUrl(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  if (base.endsWith('/messages')) return base;
  if (base.endsWith('/v1')) return `${base}/messages`;
  return `${base}/v1/messages`;
}

export function googleChatUrl(baseUrl: string, model: string, stream: boolean): string {
  let base = baseUrl.replace(/\/+$/, '');
  if (base.endsWith('/openai')) base = base.slice(0, -'/openai'.length);
  if (!/\/v1(?:beta|alpha)?$/i.test(base) && !base.includes('/models/')) {
    base = `${base}/v1beta`;
  }
  if (base.includes(':generateContent') || base.includes(':streamGenerateContent')) {
    return base;
  }
  const cleanModel = model.replace(/^models\//, '');
  const method = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
  return `${base}/models/${encodeURIComponent(cleanModel)}:${method}`;
}

function parseToolArgs(raw: string): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseToolResponseObj(raw: string): Record<string, unknown> {
  if (!raw || !raw.trim()) return { result: '' };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { result: parsed };
  } catch {
    return { result: raw };
  }
}

function addUsage(acc: LlmUsage | undefined, next: Partial<LlmUsage> | undefined): LlmUsage | undefined {
  if (!next || !Number.isFinite(next.total_tokens)) return acc;
  const p = Number(next.prompt_tokens ?? 0);
  const c = Number(next.completion_tokens ?? 0);
  const t = Number(next.total_tokens);
  if (!acc) return { prompt_tokens: p, completion_tokens: c, total_tokens: t };
  return {
    prompt_tokens: acc.prompt_tokens + p,
    completion_tokens: acc.completion_tokens + c,
    total_tokens: acc.total_tokens + t,
  };
}

function linkTimeoutAndSignal(timeoutMs: number, externalSignal?: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException('The operation timed out.', 'TimeoutError'));
  }, timeoutMs);
  (timer as { unref?: () => void }).unref?.();

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

type ProtocolRequest = {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
};

type ParsedTurnResult = {
  ok: boolean;
  text: string;
  hasTextField: boolean;
  toolCalls: LlmToolCall[];
  usage?: LlmUsage;
};

function buildOpenAiRequest(
  cfg: LlmConfig,
  history: ChatLoopMessage[],
  tools: LlmToolDefinition[],
  maxTokens: number,
  stream: boolean,
): ProtocolRequest {
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: history,
    max_tokens: maxTokens,
    temperature: 0.3,
    stream,
  };
  if (tools.length > 0) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }
  return {
    url: chatUrl(cfg.base_url),
    headers: {
      'content-type': 'application/json',
      accept: stream ? 'text/event-stream' : 'application/json',
      authorization: `Bearer ${cfg.api_key}`,
    },
    body,
  };
}

function contentToPlainText(content: LlmMessageContent): string {
  if (typeof content === 'string') return content;
  return content
    .map((part) => (part.type === 'text' ? part.text : '[image]'))
    .filter((s) => s.length > 0)
    .join('\n');
}

function parseDataUrl(url: string): { mediaType: string; data: string } | null {
  const m = url.match(/^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return null;
  return { mediaType: m[1]!.toLowerCase(), data: m[2]!.replace(/\s+/g, '') };
}

function formatHumanBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0B';
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)}MiB`;
}

/** Determine whether the target model/gateway supports multimodal Vision image_url blocks. */
export function isVisionCapableModel(cfg: Pick<LlmConfig, 'model' | 'base_url' | 'protocol' | 'vision'>): boolean {
  if (typeof cfg.vision === 'boolean') return cfg.vision;
  const model = cfg.model.toLowerCase();
  const baseUrl = cfg.base_url.toLowerCase();
  if (/deepseek-(?:chat|reasoner|r1)|text-only|embed/i.test(model)) return false;
  if (
    /gpt-4o|gpt-4\.1|gpt-5|o1|o3|o4|claude-3|claude-4|claude-sonnet|claude-opus|claude-haiku|gemini|qwen[0-9.]*-?vl|llava|pixtral|vision|glm-4v|internvl|minicpm-v|openrouter\/auto|seed/i.test(
      model,
    )
  ) {
    return true;
  }
  if (baseUrl.includes('aigora')) return true;
  if (cfg.protocol === 'anthropic' || cfg.protocol === 'google') return true;
  return false;
}

/** Format a safe metadata summary for audio/video/PDF/non-vision attachments (never exposes binary or secrets). */
export function formatAttachmentMetadataSummary(att: ResolvedMultimodalAttachment): string {
  const safeTitle = redact(att.title || att.artifact_ref).replace(/[\r\n]+/g, ' ').slice(0, 120);
  const mime = (att.mime || 'application/octet-stream').toLowerCase();
  const sizeLabel = formatHumanBytes(att.size_bytes);
  const details: string[] = [`mime=${mime}`, `size=${sizeLabel}`, `ref=${att.artifact_ref}`];
  if (att.preview?.width && att.preview?.height) {
    details.push(`resolution=${att.preview.width}x${att.preview.height}`);
  }
  if (typeof att.preview?.duration_ms === 'number' && Number.isFinite(att.preview.duration_ms)) {
    details.push(`duration=${(att.preview.duration_ms / 1000).toFixed(1)}s`);
  }
  if (typeof att.preview?.page_count === 'number' && Number.isFinite(att.preview.page_count)) {
    details.push(`pages=${att.preview.page_count}`);
  }
  const category = mime.startsWith('audio/') || att.kind === 'audio'
    ? '音频'
    : mime.startsWith('video/') || att.kind === 'video'
      ? '视频'
      : mime === 'application/pdf' || safeTitle.toLowerCase().endsWith('.pdf')
        ? 'PDF 文档'
        : mime.startsWith('image/') || att.kind === 'image'
          ? '图片'
          : '附件';
  const excerpt = att.preview?.excerpt
    ? `；摘要：${redact(att.preview.excerpt).replace(/[\r\n]+/g, ' ').slice(0, 160)}`
    : '';
  return `[${category}附件] 「${safeTitle}」(${details.join(', ')})${excerpt}`;
}

/**
 * Build standard multimodal user message content:
 * - Eligible images (image/png|jpeg|webp|gif, <=8MiB each, max 4) become standard `image_url` blocks when vision is supported.
 * - Audio/video/PDF and other non-image attachments become safe metadata summaries.
 * - Non-vision runtimes/models transparently degrade with a clear notice and metadata summaries.
 */
export function buildMultimodalUserContent(
  prompt: string,
  attachments: ResolvedMultimodalAttachment[],
  opts: { visionCapable?: boolean; runtimeLabel?: string } = {},
): MultimodalBuildResult {
  if (!attachments.length) {
    return {
      content: prompt,
      image_count: 0,
      skipped_images: [],
      metadata_summaries: [],
      vision_degraded: false,
    };
  }

  const visionCapable = opts.visionCapable !== false;
  const imageParts: LlmImageUrlContentPart[] = [];
  const skippedImages: MultimodalBuildResult['skipped_images'] = [];
  const metadataSummaries: string[] = [];
  let visionDegraded = false;

  for (const att of attachments) {
    const mime = (att.mime || '').toLowerCase().split(';')[0]!.trim();
    const isImage = mime.startsWith('image/') || att.kind === 'image';

    if (isImage) {
      if (!VISION_IMAGE_MIMES.has(mime)) {
        skippedImages.push({ artifact_ref: att.artifact_ref, reason: 'unsupported_mime' });
        metadataSummaries.push(`${formatAttachmentMetadataSummary(att)}（图片格式不支持直传视觉，已降级为元数据）`);
        continue;
      }
      const byteSize = Math.max(att.bytes ? att.bytes.byteLength : 0, att.size_bytes);
      if (byteSize > MAX_VISION_IMAGE_BYTES) {
        skippedImages.push({ artifact_ref: att.artifact_ref, reason: 'too_large' });
        metadataSummaries.push(`${formatAttachmentMetadataSummary(att)}（超过 8MiB 单图上限，已降级为元数据）`);
        continue;
      }
      if (imageParts.length >= MAX_VISION_IMAGES) {
        skippedImages.push({ artifact_ref: att.artifact_ref, reason: 'limit_exceeded' });
        metadataSummaries.push(`${formatAttachmentMetadataSummary(att)}（超过单轮最多 4 张图片上限，已降级为元数据）`);
        continue;
      }
      if (!visionCapable) {
        visionDegraded = true;
        skippedImages.push({ artifact_ref: att.artifact_ref, reason: 'vision_unsupported' });
        metadataSummaries.push(`${formatAttachmentMetadataSummary(att)}（当前模型不支持视觉直传）`);
        continue;
      }
      const dataUrl =
        att.data_url ??
        (att.bytes && att.bytes.byteLength > 0
          ? `data:${mime};base64,${Buffer.from(att.bytes).toString('base64')}`
          : undefined);
      if (!dataUrl) {
        skippedImages.push({ artifact_ref: att.artifact_ref, reason: 'unreadable' });
        metadataSummaries.push(`${formatAttachmentMetadataSummary(att)}（图片内容不可读，已降级为元数据）`);
        continue;
      }
      imageParts.push({
        type: 'image_url',
        image_url: { url: dataUrl, detail: 'auto' },
      });
      continue;
    }

    metadataSummaries.push(formatAttachmentMetadataSummary(att));
  }

  const runtimeSuffix = opts.runtimeLabel ? `（${opts.runtimeLabel}）` : '';
  const degradationNotice = visionDegraded
    ? `提示：当前模型/运行时${runtimeSuffix}不支持原生视觉输入，已将图片附件透明降级为元数据摘要处理。`
    : undefined;

  const textSegments: string[] = [];
  if (prompt.trim()) textSegments.push(prompt);
  if (metadataSummaries.length > 0) {
    textSegments.push(`【附件安全元数据摘要】\n${metadataSummaries.join('\n')}`);
  }
  if (degradationNotice) {
    textSegments.push(`【视觉降级提示】${degradationNotice}`);
  }
  const combinedText = textSegments.join('\n\n');

  const content: LlmMessageContent =
    imageParts.length > 0
      ? [{ type: 'text', text: combinedText || '请查看附带的图片。' }, ...imageParts]
      : combinedText;

  return {
    content,
    image_count: imageParts.length,
    skipped_images: skippedImages,
    metadata_summaries: metadataSummaries,
    vision_degraded: visionDegraded,
    ...(degradationNotice ? { degradation_notice: degradationNotice } : {}),
  };
}

function buildAnthropicRequest(
  cfg: LlmConfig,
  history: ChatLoopMessage[],
  tools: LlmToolDefinition[],
  maxTokens: number,
  stream: boolean,
): ProtocolRequest {
  const systemParts: string[] = [];
  const anthropicMessages: Array<{ role: 'user' | 'assistant'; content: string | Array<Record<string, unknown>> }> = [];

  let i = 0;
  while (i < history.length) {
    const msg = history[i]!;
    if (msg.role === 'system') {
      const text = contentToPlainText(msg.content);
      if (text.trim()) systemParts.push(text);
      i += 1;
      continue;
    }
    if (msg.role === 'user') {
      if (Array.isArray(msg.content)) {
        const blocks: Array<Record<string, unknown>> = [];
        for (const part of msg.content) {
          if (part.type === 'text') {
            blocks.push({ type: 'text', text: part.text });
          } else if (part.type === 'image_url') {
            const parsed = parseDataUrl(part.image_url.url);
            if (parsed) {
              blocks.push({
                type: 'image',
                source: { type: 'base64', media_type: parsed.mediaType, data: parsed.data },
              });
            } else {
              blocks.push({
                type: 'image',
                source: { type: 'url', url: part.image_url.url },
              });
            }
          }
        }
        anthropicMessages.push({ role: 'user', content: blocks });
      } else {
        anthropicMessages.push({ role: 'user', content: msg.content });
      }
      i += 1;
      continue;
    }
    if (msg.role === 'assistant') {
      if (msg.tool_calls && msg.tool_calls.length > 0) {
        const blocks: Array<Record<string, unknown>> = [];
        if (msg.content && msg.content.length > 0) {
          blocks.push({ type: 'text', text: msg.content });
        }
        for (const tc of msg.tool_calls) {
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.function.name,
            input: parseToolArgs(tc.function.arguments),
          });
        }
        anthropicMessages.push({ role: 'assistant', content: blocks });
      } else {
        anthropicMessages.push({ role: 'assistant', content: msg.content ?? '' });
      }
      i += 1;
      continue;
    }
    // Group consecutive tool results into a single user message with tool_result blocks.
    const toolBlocks: Array<Record<string, unknown>> = [];
    while (i < history.length && history[i]!.role === 'tool') {
      const tm = history[i] as Extract<ChatLoopMessage, { role: 'tool' }>;
      toolBlocks.push({
        type: 'tool_result',
        tool_use_id: tm.tool_call_id,
        content: tm.content,
      });
      i += 1;
    }
    anthropicMessages.push({ role: 'user', content: toolBlocks });
  }

  const body: Record<string, unknown> = {
    model: cfg.model,
    max_tokens: maxTokens,
    temperature: 0.3,
    stream,
    messages: anthropicMessages,
  };
  if (systemParts.length > 0) {
    body.system = systemParts.join('\n\n');
  }
  if (tools.length > 0) {
    body.tools = tools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters,
    }));
  }

  return {
    url: anthropicChatUrl(cfg.base_url),
    headers: {
      'content-type': 'application/json',
      accept: stream ? 'text/event-stream' : 'application/json',
      'x-api-key': cfg.api_key,
      'anthropic-version': '2023-06-01',
    },
    body,
  };
}

function buildGoogleRequest(
  cfg: LlmConfig,
  history: ChatLoopMessage[],
  tools: LlmToolDefinition[],
  maxTokens: number,
  stream: boolean,
): ProtocolRequest {
  const systemParts: string[] = [];
  const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];

  let i = 0;
  while (i < history.length) {
    const msg = history[i]!;
    if (msg.role === 'system') {
      const text = contentToPlainText(msg.content);
      if (text.trim()) systemParts.push(text);
      i += 1;
      continue;
    }
    if (msg.role === 'user') {
      if (Array.isArray(msg.content)) {
        const parts: Array<Record<string, unknown>> = [];
        for (const part of msg.content) {
          if (part.type === 'text') {
            parts.push({ text: part.text });
          } else if (part.type === 'image_url') {
            const parsed = parseDataUrl(part.image_url.url);
            if (parsed) {
              parts.push({ inlineData: { mimeType: parsed.mediaType, data: parsed.data } });
            } else {
              parts.push({ text: `[image: ${part.image_url.url}]` });
            }
          }
        }
        contents.push({ role: 'user', parts: parts.length > 0 ? parts : [{ text: '' }] });
      } else {
        contents.push({ role: 'user', parts: [{ text: msg.content }] });
      }
      i += 1;
      continue;
    }
    if (msg.role === 'assistant') {
      const parts: Array<Record<string, unknown>> = [];
      if (msg.content && msg.content.length > 0) {
        parts.push({ text: msg.content });
      }
      if (msg.tool_calls) {
        for (const tc of msg.tool_calls) {
          parts.push({
            functionCall: {
              name: tc.function.name,
              args: parseToolArgs(tc.function.arguments),
            },
          });
        }
      }
      contents.push({ role: 'model', parts: parts.length > 0 ? parts : [{ text: '' }] });
      i += 1;
      continue;
    }
    // Group consecutive tool results into one user message with functionResponse parts.
    const respParts: Array<Record<string, unknown>> = [];
    while (i < history.length && history[i]!.role === 'tool') {
      const tm = history[i] as Extract<ChatLoopMessage, { role: 'tool' }>;
      respParts.push({
        functionResponse: {
          name: tm.name,
          response: parseToolResponseObj(tm.content),
        },
      });
      i += 1;
    }
    contents.push({ role: 'user', parts: respParts });
  }

  const body: Record<string, unknown> = {
    contents,
    generationConfig: {
      maxOutputTokens: maxTokens,
      temperature: 0.3,
    },
  };
  if (systemParts.length > 0) {
    body.systemInstruction = { parts: [{ text: systemParts.join('\n\n') }] };
  }
  if (tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: tools.map((t) => ({
          name: t.function.name,
          description: t.function.description,
          parameters: t.function.parameters,
        })),
      },
    ];
  }

  return {
    url: googleChatUrl(cfg.base_url, cfg.model, stream),
    headers: {
      'content-type': 'application/json',
      accept: stream ? 'text/event-stream' : 'application/json',
      'x-goog-api-key': cfg.api_key,
    },
    body,
  };
}

function buildProtocolRequest(
  protocol: LlmProtocol,
  cfg: LlmConfig,
  history: ChatLoopMessage[],
  tools: LlmToolDefinition[],
  maxTokens: number,
  stream: boolean,
): ProtocolRequest {
  if (protocol === 'anthropic') return buildAnthropicRequest(cfg, history, tools, maxTokens, stream);
  if (protocol === 'google') return buildGoogleRequest(cfg, history, tools, maxTokens, stream);
  return buildOpenAiRequest(cfg, history, tools, maxTokens, stream);
}

function normalizeOpenAiCalls(rawCalls: unknown[], turn: number): LlmToolCall[] {
  const validCalls: LlmToolCall[] = [];
  for (const c of rawCalls) {
    if (!c || typeof c !== 'object') continue;
    const obj = c as Record<string, unknown>;
    const fn = obj.function && typeof obj.function === 'object' ? (obj.function as Record<string, unknown>) : null;
    const name = typeof fn?.name === 'string' ? fn.name.trim() : '';
    if (!name) continue;
    validCalls.push({
      id: typeof obj.id === 'string' && obj.id ? obj.id : `call_${turn}_${validCalls.length + 1}`,
      type: 'function',
      function: {
        name,
        arguments: typeof fn?.arguments === 'string' ? fn.arguments : JSON.stringify(fn?.arguments ?? {}),
      },
    });
  }
  return validCalls;
}

function parseOpenAiJson(body: unknown, turn: number): ParsedTurnResult {
  const parsed = body as {
    choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown } }>;
    usage?: Partial<LlmUsage>;
  } | null;
  const msg = parsed?.choices?.[0]?.message;
  if (!msg) return { ok: false, text: '', hasTextField: false, toolCalls: [] };
  const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  const toolCalls = normalizeOpenAiCalls(rawCalls, turn);
  const hasTextField = typeof msg.content === 'string';
  const text = hasTextField ? (msg.content as string).trim() : '';
  const u = parsed?.usage;
  const usage = u && Number.isFinite(u.total_tokens)
    ? { prompt_tokens: Number(u.prompt_tokens ?? 0), completion_tokens: Number(u.completion_tokens ?? 0), total_tokens: Number(u.total_tokens) }
    : undefined;
  return { ok: true, text, hasTextField, toolCalls, ...(usage ? { usage } : {}) };
}

function parseAnthropicJson(body: unknown, turn: number): ParsedTurnResult {
  const parsed = body as {
    content?: Array<Record<string, unknown>>;
    usage?: { input_tokens?: unknown; output_tokens?: unknown };
  } | null;
  if (!parsed || !Array.isArray(parsed.content)) {
    return { ok: false, text: '', hasTextField: false, toolCalls: [] };
  }
  const texts: string[] = [];
  const toolCalls: LlmToolCall[] = [];
  for (const block of parsed.content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      texts.push(block.text);
    } else if (block.type === 'tool_use' && typeof block.name === 'string' && block.name.trim()) {
      toolCalls.push({
        id: typeof block.id === 'string' && block.id ? block.id : `toolu_${turn}_${toolCalls.length + 1}`,
        type: 'function',
        function: {
          name: block.name.trim(),
          arguments: typeof block.input === 'string' ? block.input : JSON.stringify(block.input ?? {}),
        },
      });
    }
  }
  const hasTextField = texts.length > 0;
  const text = texts.join('').trim();
  const inTok = Number(parsed.usage?.input_tokens);
  const outTok = Number(parsed.usage?.output_tokens);
  const usage = Number.isFinite(inTok) || Number.isFinite(outTok)
    ? {
        prompt_tokens: Number.isFinite(inTok) ? inTok : 0,
        completion_tokens: Number.isFinite(outTok) ? outTok : 0,
        total_tokens: (Number.isFinite(inTok) ? inTok : 0) + (Number.isFinite(outTok) ? outTok : 0),
      }
    : undefined;
  return { ok: hasTextField || toolCalls.length > 0, text, hasTextField, toolCalls, ...(usage ? { usage } : {}) };
}

function parseGoogleJson(body: unknown, turn: number): ParsedTurnResult {
  const items = Array.isArray(body) ? body : [body];
  const texts: string[] = [];
  const toolCalls: LlmToolCall[] = [];
  let usage: LlmUsage | undefined;
  let sawCandidate = false;

  for (const item of items) {
    const parsed = item as {
      candidates?: Array<{ content?: { parts?: Array<Record<string, unknown>> } }>;
      usageMetadata?: { promptTokenCount?: unknown; candidatesTokenCount?: unknown; totalTokenCount?: unknown };
    } | null;
    if (!parsed || typeof parsed !== 'object') continue;
    const parts = parsed.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      sawCandidate = true;
      for (const part of parts) {
        if (!part || typeof part !== 'object') continue;
        if (typeof part.text === 'string') {
          texts.push(part.text);
        }
        const fc = part.functionCall && typeof part.functionCall === 'object' ? (part.functionCall as Record<string, unknown>) : null;
        if (fc && typeof fc.name === 'string' && fc.name.trim()) {
          toolCalls.push({
            id: typeof fc.id === 'string' && fc.id ? fc.id : `gemini_call_${turn}_${toolCalls.length + 1}`,
            type: 'function',
            function: {
              name: fc.name.trim(),
              arguments: JSON.stringify(fc.args ?? {}),
            },
          });
        }
      }
    }
    const um = parsed.usageMetadata;
    if (um && (Number.isFinite(Number(um.totalTokenCount)) || Number.isFinite(Number(um.promptTokenCount)))) {
      const p = Number(um.promptTokenCount ?? 0);
      const c = Number(um.candidatesTokenCount ?? 0);
      const t = Number.isFinite(Number(um.totalTokenCount)) ? Number(um.totalTokenCount) : p + c;
      usage = { prompt_tokens: Number.isFinite(p) ? p : 0, completion_tokens: Number.isFinite(c) ? c : 0, total_tokens: t };
    }
  }

  const hasTextField = texts.length > 0;
  return {
    ok: sawCandidate && (hasTextField || toolCalls.length > 0),
    text: texts.join('').trim(),
    hasTextField,
    toolCalls,
    ...(usage ? { usage } : {}),
  };
}

function parseProtocolJson(protocol: LlmProtocol, body: unknown, turn: number): ParsedTurnResult {
  if (protocol === 'anthropic') return parseAnthropicJson(body, turn);
  if (protocol === 'google') return parseGoogleJson(body, turn);
  return parseOpenAiJson(body, turn);
}

async function readSseTurn(
  protocol: LlmProtocol,
  res: Response,
  turn: number,
  opts: { signal?: AbortSignal; onDelta?: (delta: string) => void },
): Promise<{ aborted: boolean; result: ParsedTurnResult }> {
  const body = res.body;
  if (!body) {
    return { aborted: Boolean(opts.signal?.aborted), result: { ok: false, text: '', hasTextField: false, toolCalls: [] } };
  }

  const reader = body.getReader();
  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  if (opts.signal) {
    if (opts.signal.aborted) {
      onAbort();
      return { aborted: true, result: { ok: false, text: '', hasTextField: false, toolCalls: [] } };
    }
    opts.signal.addEventListener('abort', onAbort, { once: true });
  }

  let sawFrame = false;
  let textBuf = '';
  let sawText = false;
  let turnUsage: LlmUsage | undefined;

  // OpenAI incremental tool_calls keyed by index
  const openAiToolMap = new Map<number, { id: string; name: string; arguments: string }>();

  // Anthropic incremental blocks keyed by index
  const anthropicBlocks = new Map<number, { type: 'text' | 'tool_use'; id: string; name: string; argsBuf: string }>();
  let anthropicInputTokens = 0;
  let anthropicOutputTokens = 0;
  let sawAnthropicUsage = false;

  // Google tool calls collected across chunks
  const googleToolCalls: LlmToolCall[] = [];

  const handleEvent = (eventName: string, data: Record<string, unknown>) => {
    if (opts.signal?.aborted) return;
    sawFrame = true;

    if (protocol === 'openai') {
      const u = data.usage as Partial<LlmUsage> | undefined;
      if (u && Number.isFinite(Number(u.total_tokens))) {
        turnUsage = {
          prompt_tokens: Number(u.prompt_tokens ?? 0),
          completion_tokens: Number(u.completion_tokens ?? 0),
          total_tokens: Number(u.total_tokens),
        };
      }
      const choices = Array.isArray(data.choices) ? (data.choices as Array<Record<string, unknown>>) : [];
      const first = choices[0];
      if (!first) return;
      const delta = (first.delta ?? first.message) as Record<string, unknown> | undefined;
      if (!delta) return;
      if (typeof delta.content === 'string') {
        sawText = true;
        if (delta.content.length > 0) {
          textBuf += delta.content;
          opts.onDelta?.(delta.content);
        }
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const rawTc of delta.tool_calls) {
          if (!rawTc || typeof rawTc !== 'object') continue;
          const tc = rawTc as Record<string, unknown>;
          const idx = typeof tc.index === 'number' && Number.isInteger(tc.index) ? tc.index : 0;
          let entry = openAiToolMap.get(idx);
          if (!entry) {
            entry = { id: `call_${turn}_${idx + 1}`, name: '', arguments: '' };
            openAiToolMap.set(idx, entry);
          }
          if (typeof tc.id === 'string' && tc.id) entry.id = tc.id;
          const fn = tc.function && typeof tc.function === 'object' ? (tc.function as Record<string, unknown>) : null;
          if (fn) {
            if (typeof fn.name === 'string' && fn.name) entry.name += fn.name;
            if (typeof fn.arguments === 'string') entry.arguments += fn.arguments;
          }
        }
      }
      return;
    }

    if (protocol === 'anthropic') {
      const evType = typeof data.type === 'string' ? data.type : eventName;
      if (evType === 'message_start') {
        const msgObj = data.message as { usage?: { input_tokens?: unknown; output_tokens?: unknown } } | undefined;
        if (msgObj?.usage) {
          if (Number.isFinite(Number(msgObj.usage.input_tokens))) {
            anthropicInputTokens = Number(msgObj.usage.input_tokens);
            sawAnthropicUsage = true;
          }
          if (Number.isFinite(Number(msgObj.usage.output_tokens))) {
            anthropicOutputTokens = Number(msgObj.usage.output_tokens);
            sawAnthropicUsage = true;
          }
        }
      } else if (evType === 'content_block_start') {
        const idx = typeof data.index === 'number' ? data.index : 0;
        const cb = data.content_block as Record<string, unknown> | undefined;
        if (cb?.type === 'text') {
          anthropicBlocks.set(idx, { type: 'text', id: '', name: '', argsBuf: '' });
          if (typeof cb.text === 'string') {
            sawText = true;
            if (cb.text.length > 0) {
              textBuf += cb.text;
              opts.onDelta?.(cb.text);
            }
          }
        } else if (cb?.type === 'tool_use') {
          const id = typeof cb.id === 'string' && cb.id ? cb.id : `toolu_${turn}_${idx + 1}`;
          const name = typeof cb.name === 'string' ? cb.name : '';
          const initialInput = cb.input && typeof cb.input === 'object' && Object.keys(cb.input as Record<string, unknown>).length > 0
            ? JSON.stringify(cb.input)
            : '';
          anthropicBlocks.set(idx, { type: 'tool_use', id, name, argsBuf: initialInput });
        }
      } else if (evType === 'content_block_delta') {
        const idx = typeof data.index === 'number' ? data.index : 0;
        const delta = data.delta as Record<string, unknown> | undefined;
        if (!delta) return;
        if (delta.type === 'text_delta' && typeof delta.text === 'string') {
          sawText = true;
          if (delta.text.length > 0) {
            textBuf += delta.text;
            opts.onDelta?.(delta.text);
          }
        } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          const blk = anthropicBlocks.get(idx);
          if (blk && blk.type === 'tool_use') {
            blk.argsBuf += delta.partial_json;
          }
        }
      } else if (evType === 'message_delta') {
        const usageObj = data.usage as { input_tokens?: unknown; output_tokens?: unknown } | undefined;
        if (usageObj) {
          if (Number.isFinite(Number(usageObj.input_tokens))) {
            anthropicInputTokens = Number(usageObj.input_tokens);
            sawAnthropicUsage = true;
          }
          if (Number.isFinite(Number(usageObj.output_tokens))) {
            anthropicOutputTokens = Number(usageObj.output_tokens);
            sawAnthropicUsage = true;
          }
        }
      }
      return;
    }

    // Google Gemini SSE chunk
    const candidates = Array.isArray(data.candidates) ? (data.candidates as Array<Record<string, unknown>>) : [];
    const content = candidates[0]?.content as { parts?: Array<Record<string, unknown>> } | undefined;
    if (Array.isArray(content?.parts)) {
      for (const part of content.parts) {
        if (!part || typeof part !== 'object') continue;
        if (typeof part.text === 'string') {
          sawText = true;
          if (part.text.length > 0) {
            textBuf += part.text;
            opts.onDelta?.(part.text);
          }
        }
        const fc = part.functionCall && typeof part.functionCall === 'object' ? (part.functionCall as Record<string, unknown>) : null;
        if (fc && typeof fc.name === 'string' && fc.name.trim()) {
          googleToolCalls.push({
            id: typeof fc.id === 'string' && fc.id ? fc.id : `gemini_call_${turn}_${googleToolCalls.length + 1}`,
            type: 'function',
            function: {
              name: fc.name.trim(),
              arguments: JSON.stringify(fc.args ?? {}),
            },
          });
        }
      }
    }
    const um = data.usageMetadata as { promptTokenCount?: unknown; candidatesTokenCount?: unknown; totalTokenCount?: unknown } | undefined;
    if (um && (Number.isFinite(Number(um.totalTokenCount)) || Number.isFinite(Number(um.promptTokenCount)))) {
      const p = Number(um.promptTokenCount ?? 0);
      const c = Number(um.candidatesTokenCount ?? 0);
      const t = Number.isFinite(Number(um.totalTokenCount)) ? Number(um.totalTokenCount) : p + c;
      turnUsage = { prompt_tokens: Number.isFinite(p) ? p : 0, completion_tokens: Number.isFinite(c) ? c : 0, total_tokens: t };
    }
  };

  const decoder = new TextDecoder();
  let lineBuffer = '';
  let currentEvent = '';
  let pendingDataLines: string[] = [];

  const processLine = (rawLine: string) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      if (pendingDataLines.length > 0) {
        const joined = pendingDataLines.join('\n').trim();
        pendingDataLines = [];
        if (joined && joined !== '[DONE]') {
          try {
            const parsed = JSON.parse(joined);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              handleEvent(currentEvent, parsed as Record<string, unknown>);
            }
          } catch {
            // ignore malformed trailing frame
          }
        }
      }
      currentEvent = '';
      return;
    }
    if (line.startsWith(':')) return;
    if (line.startsWith('event:')) {
      currentEvent = line.slice(6).trim();
      return;
    }
    if (line.startsWith('data:')) {
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') {
        pendingDataLines = [];
        return;
      }
      if (pendingDataLines.length === 0) {
        try {
          const parsed = JSON.parse(payload);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            handleEvent(currentEvent, parsed as Record<string, unknown>);
            return;
          }
        } catch {
          // May be multi-line SSE data payload; accumulate until blank line.
        }
      }
      pendingDataLines.push(payload);
    }
  };

  try {
    while (true) {
      if (opts.signal?.aborted) {
        return { aborted: true, result: { ok: false, text: '', hasTextField: false, toolCalls: [] } };
      }
      const { value, done } = await reader.read();
      if (done) break;
      lineBuffer += decoder.decode(value, { stream: true });
      const lines = lineBuffer.split('\n');
      lineBuffer = lines.pop() ?? '';
      for (const line of lines) {
        processLine(line);
        if (opts.signal?.aborted) {
          return { aborted: true, result: { ok: false, text: '', hasTextField: false, toolCalls: [] } };
        }
      }
    }
    lineBuffer += decoder.decode();
    if (lineBuffer.length > 0) {
      for (const line of lineBuffer.split('\n')) {
        processLine(line);
      }
    }
    processLine('');
  } catch {
    if (opts.signal?.aborted) {
      return { aborted: true, result: { ok: false, text: '', hasTextField: false, toolCalls: [] } };
    }
    throw new Error('stream_read_failed');
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
  }

  if (opts.signal?.aborted) {
    return { aborted: true, result: { ok: false, text: '', hasTextField: false, toolCalls: [] } };
  }

  let toolCalls: LlmToolCall[] = [];
  if (protocol === 'openai') {
    toolCalls = [...openAiToolMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v)
      .filter((v) => v.name.trim().length > 0)
      .map((v) => ({
        id: v.id,
        type: 'function' as const,
        function: { name: v.name.trim(), arguments: v.arguments || '{}' },
      }));
  } else if (protocol === 'anthropic') {
    toolCalls = [...anthropicBlocks.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v)
      .filter((v) => v.type === 'tool_use' && v.name.trim().length > 0)
      .map((v) => ({
        id: v.id,
        type: 'function' as const,
        function: { name: v.name.trim(), arguments: v.argsBuf || '{}' },
      }));
    if (sawAnthropicUsage) {
      turnUsage = {
        prompt_tokens: anthropicInputTokens,
        completion_tokens: anthropicOutputTokens,
        total_tokens: anthropicInputTokens + anthropicOutputTokens,
      };
    }
  } else {
    toolCalls = googleToolCalls;
  }

  const ok = sawFrame && (sawText || toolCalls.length > 0);
  return {
    aborted: false,
    result: {
      ok,
      text: textBuf.trim(),
      hasTextField: sawText,
      toolCalls,
      ...(turnUsage ? { usage: turnUsage } : {}),
    },
  };
}

function toLoopHistory(messages: ChatMessageIn[]): ChatLoopMessage[] {
  return messages.map((m) =>
    m.role === 'assistant'
      ? { role: 'assistant', content: contentToPlainText(m.content) }
      : { role: m.role, content: m.content },
  );
}

export async function chatComplete(
  cfg: LlmConfig,
  messages: ChatMessageIn[],
  opts: { max_tokens: number; timeout_ms?: number; fetchImpl?: typeof fetch; signal?: AbortSignal } = { max_tokens: 600 },
): Promise<LlmOutcome> {
  const started = Date.now();
  const protocol = resolveLlmProtocol(cfg);
  const history = toLoopHistory(messages);
  const req = buildProtocolRequest(protocol, cfg, history, [], opts.max_tokens, false);
  const linked = linkTimeoutAndSignal(opts.timeout_ms ?? 60_000, opts.signal);
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(req.url, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal: linked.signal,
    });
  } catch (err) {
    linked.cleanup();
    if (opts.signal?.aborted) {
      return { kind: 'unknown', code: 'aborted', message: ABORTED_UNKNOWN_MESSAGE };
    }
    const code = String((err as { code?: unknown }).code ?? (err as { name?: unknown }).name ?? 'network_error');
    if (NOT_SENT.has(code)) return { kind: 'failed', code: 'unreachable', message: '连不上模型服务。' };
    return { kind: 'unknown', code: code === 'TimeoutError' ? 'timeout' : 'network_error', message: '请求已发出但没有收到结果，是否计费未知。' };
  }
  linked.cleanup();
  if (res.status >= 400 && res.status < 500) {
    const detail = await res.text().catch(() => '');
    const classified = classifyLlmHttpError(res.status, detail);
    return { kind: 'failed', code: classified.code, message: classified.message };
  }
  if (!res.ok) return { kind: 'unknown', code: 'upstream_error', message: `模型服务出错（HTTP ${res.status}），是否计费未知。` };
  const body = await res.json().catch(() => null);
  const parsed = parseProtocolJson(protocol, body, 1);
  if (!parsed.ok || !parsed.hasTextField) {
    return { kind: 'unknown', code: 'malformed_response', message: '模型服务返回了无法识别的内容，是否计费未知。' };
  }
  return { kind: 'ok', text: parsed.text, ...(parsed.usage ? { usage: parsed.usage } : {}), latency_ms: Date.now() - started };
}

async function runToolLoop(
  cfg: LlmConfig,
  messages: ChatMessageIn[],
  tools: LlmToolDefinition[],
  executor: (name: string, args: Record<string, unknown>, toolCallId: string) => Promise<ToolExecutionResult>,
  opts: ChatStreamWithToolsOpts & { stream: boolean },
): Promise<ChatWithToolsOutcome> {
  const started = Date.now();
  const protocol = resolveLlmProtocol(cfg);
  const maxTurns = Math.max(1, Math.min(MAX_TOOL_TURNS_LIMIT, Math.floor(opts.max_turns ?? MAX_TOOL_TURNS_LIMIT)));
  const maxTokens = opts.max_tokens ?? 800;
  const fetchFn = opts.fetchImpl ?? fetch;
  const history = toLoopHistory(messages);
  const toolTrace: ToolTraceEntry[] = [];
  let totalUsage: LlmUsage | undefined;
  let lastText = '';
  let requestSent = false;

  for (let turn = 1; turn <= maxTurns; turn++) {
    if (opts.signal?.aborted) {
      return requestSent
        ? { kind: 'unknown', code: 'aborted', message: ABORTED_UNKNOWN_MESSAGE }
        : { kind: 'failed', code: 'aborted', message: '已中止本次生成。' };
    }

    const req = buildProtocolRequest(protocol, cfg, history, tools, maxTokens, opts.stream);
    const linked = linkTimeoutAndSignal(opts.timeout_ms ?? 60_000, opts.signal);
    let res: Response;
    requestSent = true;
    try {
      res = await fetchFn(req.url, {
        method: 'POST',
        headers: req.headers,
        body: JSON.stringify(req.body),
        signal: linked.signal,
      });
    } catch (err) {
      linked.cleanup();
      if (opts.signal?.aborted) {
        return { kind: 'unknown', code: 'aborted', message: ABORTED_UNKNOWN_MESSAGE };
      }
      const code = String((err as { code?: unknown }).code ?? (err as { name?: unknown }).name ?? 'network_error');
      // Only guaranteed not-charged if this happened on turn 1 before any request left the socket.
      if (turn === 1 && NOT_SENT.has(code)) {
        return { kind: 'failed', code: 'unreachable', message: '连不上模型服务。' };
      }
      return {
        kind: 'unknown',
        code: code === 'TimeoutError' ? 'timeout' : 'network_error',
        message: '请求已发出但没有收到结果，是否计费未知。',
      };
    }
    linked.cleanup();

    if (opts.signal?.aborted) {
      void res.body?.cancel().catch(() => undefined);
      return { kind: 'unknown', code: 'aborted', message: ABORTED_UNKNOWN_MESSAGE };
    }

    if (res.status >= 400 && res.status < 500) {
      const detail = await res.text().catch(() => '');
      const classified = classifyLlmHttpError(res.status, detail);
      if (turn === 1) return { kind: 'failed', code: classified.code, message: classified.message };
      return { kind: 'unknown', code: classified.code, message: `${classified.message}（前序轮次已发生，是否计费未知）` };
    }
    if (!res.ok) {
      return { kind: 'unknown', code: 'upstream_error', message: `模型服务出错（HTTP ${res.status}），是否计费未知。` };
    }

    let parsedTurn: ParsedTurnResult;
    const contentType = res.headers.get('content-type')?.toLowerCase() ?? '';
    const useSse = opts.stream && (contentType.includes('text/event-stream') || (!contentType.includes('application/json') && res.body !== null));
    if (useSse) {
      try {
        const sseOut = await readSseTurn(protocol, res, turn, {
          ...(opts.signal ? { signal: opts.signal } : {}),
          ...(opts.onDelta ? { onDelta: opts.onDelta } : {}),
        });
        if (sseOut.aborted) {
          return { kind: 'unknown', code: 'aborted', message: ABORTED_UNKNOWN_MESSAGE };
        }
        parsedTurn = sseOut.result;
      } catch {
        if (opts.signal?.aborted) {
          return { kind: 'unknown', code: 'aborted', message: ABORTED_UNKNOWN_MESSAGE };
        }
        return { kind: 'unknown', code: 'network_error', message: '请求已发出但没有收到结果，是否计费未知。' };
      }
    } else {
      const body = await res.json().catch(() => null);
      if (opts.signal?.aborted) {
        return { kind: 'unknown', code: 'aborted', message: ABORTED_UNKNOWN_MESSAGE };
      }
      parsedTurn = parseProtocolJson(protocol, body, turn);
      if (opts.stream && parsedTurn.ok && parsedTurn.text) {
        opts.onDelta?.(parsedTurn.text);
      }
    }

    if (!parsedTurn.ok) {
      return { kind: 'unknown', code: 'malformed_response', message: '模型服务返回了无法识别的内容，是否计费未知。' };
    }

    totalUsage = addUsage(totalUsage, parsedTurn.usage);
    if (parsedTurn.text) lastText = parsedTurn.text;

    if (parsedTurn.toolCalls.length === 0) {
      if (!parsedTurn.hasTextField && !parsedTurn.text) {
        return { kind: 'unknown', code: 'malformed_response', message: '模型服务返回了无法识别的内容，是否计费未知。' };
      }
      return {
        kind: 'ok',
        text: parsedTurn.text,
        ...(totalUsage ? { usage: totalUsage } : {}),
        latency_ms: Date.now() - started,
        model: cfg.model,
        tool_trace: toolTrace,
      };
    }

    history.push({
      role: 'assistant',
      content: parsedTurn.hasTextField ? parsedTurn.text : null,
      tool_calls: parsedTurn.toolCalls,
    });

    for (const call of parsedTurn.toolCalls) {
      if (opts.signal?.aborted) {
        return { kind: 'unknown', code: 'aborted', message: ABORTED_UNKNOWN_MESSAGE };
      }
      const parsedArgs = parseToolArgs(call.function.arguments);
      opts.onToolStart?.(call.function.name, parsedArgs, call.id);
      const t0 = Date.now();
      let execResult: ToolExecutionResult;
      try {
        execResult = await executor(call.function.name, parsedArgs, call.id);
      } catch (err) {
        execResult = {
          status: 'error',
          content: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
        };
      }
      const entry: ToolTraceEntry = {
        turn,
        tool_call_id: call.id,
        name: call.function.name,
        args: parsedArgs,
        status: execResult.status,
        duration_ms: Date.now() - t0,
        result_preview: (execResult.preview ?? execResult.content).slice(0, 200),
      };
      toolTrace.push(entry);
      opts.onToolEnd?.(entry);
      opts.onToolTrace?.(entry);
      if (opts.signal?.aborted) {
        return { kind: 'unknown', code: 'aborted', message: ABORTED_UNKNOWN_MESSAGE };
      }
      history.push({
        role: 'tool',
        tool_call_id: call.id,
        name: call.function.name,
        content: execResult.content,
      });
    }
  }

  return {
    kind: 'ok',
    text: lastText || `已完成 ${toolTrace.length} 次工具调用（达到最大轮次 ${maxTurns}）。`,
    ...(totalUsage ? { usage: totalUsage } : {}),
    latency_ms: Date.now() - started,
    model: cfg.model,
    tool_trace: toolTrace,
  };
}

/**
 * Multi-turn tool-calling loop (max 6 turns, non-streaming).
 * Preserves the same three-valued billing semantics (`ok` | `failed` | `unknown`) as `chatComplete`.
 */
export async function chatWithTools(
  cfg: LlmConfig,
  messages: ChatMessageIn[],
  tools: LlmToolDefinition[],
  executor: (name: string, args: Record<string, unknown>, toolCallId: string) => Promise<ToolExecutionResult>,
  opts: {
    max_tokens?: number;
    max_turns?: number;
    timeout_ms?: number;
    fetchImpl?: typeof fetch;
    onToolTrace?: (entry: ToolTraceEntry) => void;
  } = {},
): Promise<ChatWithToolsOutcome> {
  return runToolLoop(cfg, messages, tools, executor, { ...opts, stream: false });
}

/**
 * Multi-turn streaming tool-calling loop supporting OpenAI SSE, native Anthropic Messages SSE,
 * native Google Gemini SSE, and graceful AbortSignal cancellation.
 */
export async function chatStreamWithTools(
  cfg: LlmConfig,
  messages: ChatMessageIn[],
  tools: LlmToolDefinition[],
  executor: (name: string, args: Record<string, unknown>, toolCallId: string) => Promise<ToolExecutionResult>,
  opts: ChatStreamWithToolsOpts = {},
): Promise<ChatWithToolsOutcome> {
  return runToolLoop(cfg, messages, tools, executor, { ...opts, stream: true });
}

/** Rough token estimate for budgeting before the call (CJK-heavy text ≈ 1 token per 1.5 chars; ~256 tok per image). */
export function estimateTokens(messages: ChatMessageIn[]): number {
  let chars = 0;
  let imageTokens = 0;
  for (const m of messages) {
    if (typeof m.content === 'string') {
      chars += m.content.length;
    } else {
      for (const part of m.content) {
        if (part.type === 'text') chars += part.text.length;
        else if (part.type === 'image_url') imageTokens += 256;
      }
    }
  }
  return Math.ceil(chars / 1.5) + imageTokens + 8 * messages.length;
}

/**
 * Classify HTTP 4xx errors from upstream LLM providers into structured error codes
 * with concise Chinese user-facing messages (no raw JSON dumps, no secret leaks).
 */
export function classifyLlmHttpError(status: number, rawDetail = ''): { code: string; message: string } {
  if (status === 402) {
    return {
      code: 'insufficient_balance',
      message: '模型服务余额不足（HTTP 402），请先充值或切换可用模型。',
    };
  }
  if (status === 401) {
    return {
      code: 'invalid_api_key',
      message: 'API Key 无效或已过期（HTTP 401），请检查密钥配置后重试。',
    };
  }
  if (status === 429) {
    return {
      code: 'rate_limited',
      message: '请求过于频繁，已触发速率限制（HTTP 429），请稍后重试。',
    };
  }
  if (status === 403) {
    return {
      code: 'unauthorized',
      message: '模型服务拒绝访问（HTTP 403），请检查当前密钥权限。',
    };
  }
  if (status === 404) {
    return {
      code: 'not_found',
      message: '请求的模型或接口地址不存在（HTTP 404），请检查模型名称与 Base URL。',
    };
  }
  const summary = extractConciseUpstreamReason(rawDetail);
  return {
    code: 'rejected',
    message: summary ? `模型服务拒绝了请求（HTTP ${status}）：${summary}` : `模型服务拒绝了请求（HTTP ${status}）。`,
  };
}

function extractConciseUpstreamReason(rawDetail: string): string {
  const trimmed = rawDetail.trim();
  if (!trimmed) return '';
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      const nested = rec.error && typeof rec.error === 'object' ? (rec.error as Record<string, unknown>) : undefined;
      const msg =
        (typeof nested?.message === 'string' && nested.message.trim()) ||
        (typeof rec.message === 'string' && rec.message.trim()) ||
        (typeof rec.detail === 'string' && rec.detail.trim()) ||
        '';
      return msg ? redact(msg).replace(/\s+/g, ' ').slice(0, 120) : '';
    }
  } catch {
    // Non-JSON plain text error
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return '';
  return redact(trimmed).replace(/\s+/g, ' ').slice(0, 120);
}

/** Strip anything that looks like a bearer token or key from upstream error text before showing it. */
export function redact(text: string): string {
  return text.replace(/(sk|ak|ag|key|token)[-_][A-Za-z0-9_-]{8,}/gi, '[redacted]').replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
}
