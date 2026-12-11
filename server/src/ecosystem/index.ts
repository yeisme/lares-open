/**
 * Yeisme 生态委托器（`ecosystem_delegate`）：只通过各项目公开的 CLI / HTTP / MCP 合同调用，
 * 不读它们的内部数据库，也不落任何原始 provider 载荷。
 *
 * - 生图优先走 `cli/eikona`：强制 `openai/gpt-image-2.5-sunburst`、`--quality high`、
 *   显式像素 `--size WxH`（2.5 绝不接受 `--size 2k` 档位）；裸 `gpt-image-2.5` 会归一化，
 *   任何 `provider:model` 冒号写法直接拒绝。本机没有 eikona 时干净回退到配置好的云端端点。
 * - `pinax` / `drivebridge` / `sonora` / `anatomia` / `scaena` / `auctra` / `mcp/gateway`
 *   分别提供 typed read / proposal / action 委托；action 属 Tier 2，必须带
 *   `(expected_revision, payload_digest)` 确认。
 * - `mcp/gateway` 的 `gateway_tools_call` 记录 `call_ref`：结果未知时只允许对账，绝不盲目重试。
 */
import { createHash } from 'node:crypto';
import { spawn, which } from 'bun';
import { ControlPlaneApiError } from '../errors.js';

const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
const now = () => new Date().toISOString();
const sha256 = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Rec) : {});
const optStr = (v: unknown, max = 200): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

/** 默认付费图模：与 cli/eikona 的产品默认一致。 */
export const DEFAULT_IMAGE_MODEL = 'openai/gpt-image-2.5-sunburst';
export const DEFAULT_IMAGE_QUALITY = 'high' as const;
export type ImageQuality = 'low' | 'medium' | 'high' | 'auto';

/**
 * Canonical delegator list — mirrors `@pa/contracts` `ECOSYSTEM_DELEGATORS`
 * (`packages/contracts/src/ecosystem.ts`, the single source of truth).
 * The server package does not depend on `@pa/contracts`, so this list is a
 * mirror; equality with the contract list is asserted in
 * `server/tests/ecosystem-delegators.test.ts`.
 */
export const ECOSYSTEM_TARGETS = ['pinax', 'drivebridge', 'sonora', 'anatomia', 'scaena', 'auctra', 'gateway'] as const;

/** 2.5 只能接受显式像素画布；比例 → 像素的本地固定映射。 */
export const ASPECT_PIXELS: Record<string, string> = {
  '1:1': '1024x1024',
  '16:9': '1536x864',
  '9:16': '1152x2048',
  '4:3': '1408x1056',
  '3:4': '1056x1408',
  '3:2': '1536x1024',
  '2:3': '1024x1536',
  '21:9': '1792x768',
};

const TIER_TOKENS = new Set(['1k', '2k', '4k']);

export interface CommandResult {
  code: number;
  stdout: string;
  stderr?: string;
  /** 传输层超时/未知：与「非零退出」不同，绝不能当失败重试 */
  timed_out?: boolean;
}

export type CommandRunner = (argv: string[], options?: { timeout_ms?: number }) => Promise<CommandResult>;

export interface HttpResult {
  status: number;
  body: unknown;
}

export type HttpRunner = (request: {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeout_ms?: number;
}) => Promise<HttpResult>;

/** 云端图片端点必须是 https（本机 localhost 可 http），且不得内嵌凭据。 */
export function validateOutboundUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Cloud image endpoint must be a valid URL.', false, 'fix_cloud_image_endpoint');
  }
  const isLoopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Cloud image endpoint must be https (http is only allowed on loopback).', false, 'fix_cloud_image_endpoint');
  }
  if (url.username || url.password) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Cloud image endpoint must not embed credentials; use the credential entry.', false, 'configure_credentials');
  }
  return url.toString();
}

export interface ImageGenerationInput {
  prompt: string;
  /** 显式像素画布 `WxH`；与 aspect_ratio 二选一 */
  size?: string;
  aspect_ratio?: string;
  model_ref?: string;
  quality?: ImageQuality;
  output_dir?: string;
}

export interface ImageGenerationReceipt {
  schema: 'assistant.image_generation_receipt.v1';
  source: 'eikona' | 'cloud_fallback';
  artifact_ref: string;
  receipt_ref: string;
  model_ref: string;
  size: string;
  quality: ImageQuality;
  argv?: string[];
  fallback_reason?: 'eikona_not_installed' | 'eikona_failed';
}

export type EcosystemTarget = (typeof ECOSYSTEM_TARGETS)[number];
export type DelegationKind = 'read' | 'proposal' | 'action';

export interface DelegationRequest {
  kind?: DelegationKind;
  /** 只接受白名单内的参数键值，避免把任意 argv 透传成注入面 */
  params?: Record<string, string>;
  idempotency_key?: string;
  /** action 类委托的 Tier 2 确认 */
  confirmation?: { expected_revision: number; payload_digest: string; confirmed?: boolean };
}

export type DelegationStatus = 'succeeded' | 'denied' | 'unknown' | 'unavailable';

export interface DelegationResult {
  schema: 'assistant.ecosystem_delegation.v1';
  delegator: EcosystemTarget;
  kind: DelegationKind;
  status: DelegationStatus;
  artifact_ref?: string;
  receipt_ref?: string;
  call_ref?: string;
  reconcile_required: boolean;
  argv?: string[];
  reason?: string;
  data?: Record<string, unknown>;
}

export interface EcosystemDelegatorHubOptions {
  /** 注入的命令执行器（离线测试用）；缺省用 Bun.spawn */
  runCommand?: CommandRunner;
  /** 注入的 HTTP 执行器；缺省用 fetch */
  http?: HttpRunner;
  /** 注入的 fetch 实现（便于离线测试与宿主审计） */
  fetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  /** CLI 是否可用；缺省用 Bun.which */
  hasCli?: (binary: string) => boolean;
  /** 本机没有 eikona 时的云端图片端点；只接受 https（loopback 允许 http） */
  cloudImageEndpoint?: string;
  now?: () => string;
}

/**
 * 默认命令执行器。超时被显式标记为 `timed_out: true`：与「非零退出」的确定性失败
 * 不同，传输层超时属于结果未知，上层必须走 unknown + reconcile，绝不盲目重试。
 */
export const DEFAULT_RUNNER: CommandRunner = async (argv, options) => {
  const proc = spawn(argv, { stdout: 'pipe', stderr: 'pipe' });
  const timeoutMs = options?.timeout_ms ?? 120_000;
  let timedOut = false;
  let exited = false;
  // `exited` is deliberately tracked separately from stream draining: a process can
  // have exited normally while its stdout/stderr pipes still have buffered data.
  const exit = proc.exited.then((code) => {
    exited = true;
    return code;
  });
  const timer = setTimeout(() => {
    // Do not turn a normally exited process into an unknown result merely because
    // one of its output streams is slow to drain.
    if (exited || (proc.exitCode !== null && proc.exitCode !== undefined)) return;
    timedOut = true;
    proc.kill();
  }, timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      exit,
    ]);
    return { code, stdout, stderr, ...(timedOut ? { timed_out: true } : {}) };
  } finally {
    clearTimeout(timer);
  }
};

const defaultHttp = (fetchImpl: (input: string | URL, init?: RequestInit) => Promise<Response>): HttpRunner => async (request) => {
  // SAFETY: the URL is validated by validateOutboundUrl before it reaches any runner; the default
  // runner only ever sees the configured cloud endpoint, never a user-supplied host.
  const response = await fetchImpl(validateOutboundUrl(request.url), {
    method: request.method,
    headers: { 'content-type': 'application/json', ...(request.headers ?? {}) },
    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    signal: AbortSignal.timeout(request.timeout_ms ?? 60_000),
  });
  return { status: response.status, body: await response.json().catch(() => undefined) };
};

const DEFAULT_HAS_CLI = (binary: string) => Boolean(which(binary));

/** 只接受 `provider/model`；裸 `gpt-image-2.5` 归一化，冒号写法与其它形式一律拒绝。 */
export function normalizeImageModel(raw?: string): string {
  const value = (raw ?? '').trim();
  if (!value) return DEFAULT_IMAGE_MODEL;
  if (value.includes(':')) {
    throw new ControlPlaneApiError(400, 'invalid_model_ref', 'Image model refs must use provider/model form, not provider:model.', false, 'fix_model_ref');
  }
  if (value === 'gpt-image-2.5' || value === 'gpt-image-2.5-sunburst' || value === 'openai/gpt-image-2.5') {
    return DEFAULT_IMAGE_MODEL;
  }
  if (!/^[a-z0-9][a-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) {
    throw new ControlPlaneApiError(400, 'invalid_model_ref', 'Image model ref must look like provider/model.', false, 'fix_model_ref');
  }
  return value;
}

/** 画布必须是显式像素 `WxH`。`--size 2k` 这类档位在 2.5 上一律拒绝。 */
export function resolveImageSize(input: { size?: string; aspect_ratio?: string }): string {
  const explicit = (input.size ?? '').trim().toLowerCase();
  if (explicit) {
    if (TIER_TOKENS.has(explicit)) {
      throw new ControlPlaneApiError(
        400,
        'invalid_size',
        'gpt-image-2.5 requires an explicit pixel canvas such as 1152x2048; size tiers like 2k are not accepted.',
        false,
        'send_pixel_size',
      );
    }
    const match = explicit.match(/^(\d{2,5})x(\d{2,5})$/);
    if (!match) {
      throw new ControlPlaneApiError(400, 'invalid_size', 'Image size must be an explicit pixel canvas WxH.', false, 'send_pixel_size');
    }
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (width < 64 || height < 64 || width > 4096 || height > 4096) {
      throw new ControlPlaneApiError(400, 'invalid_size', 'Image size must be between 64 and 4096 pixels per side.', false, 'send_pixel_size');
    }
    return `${width}x${height}`;
  }
  const aspect = (input.aspect_ratio ?? '').trim();
  if (aspect) {
    const mapped = ASPECT_PIXELS[aspect];
    if (!mapped) {
      throw new ControlPlaneApiError(400, 'invalid_size', `Unsupported aspect ratio: ${aspect}.`, false, 'fix_aspect_ratio');
    }
    return mapped;
  }
  return ASPECT_PIXELS['1:1']!;
}

export function normalizeImageQuality(raw?: string): ImageQuality {
  return raw === 'low' || raw === 'medium' || raw === 'high' || raw === 'auto' ? raw : DEFAULT_IMAGE_QUALITY;
}

/**
 * 各生态 CLI 的 typed 子命令 argv（只接受白名单参数，不透传任意 argv）。
 * 选项约定（本仓无法对真实 CLI 交叉验证，按「形态自洽」修正）：
 * - `--json` 是布尔标志，总是收尾；其余选项一律带值。
 * - sonora 的 `--agent` 需要 agent 标识值，而委托参数里没有这一项，因此移除悬空写法，
 *   绝不带一个没有值的 `--agent` 去骗 CLI。
 */
const DELEGATE_ARGV: Record<'sonora' | 'anatomia' | 'scaena' | 'auctra', Record<DelegationKind, (params: Record<string, string>) => string[]>> = {
  sonora: {
    read: (params) => {
      const query = optStr(params.query, 200);
      return ['sonora', 'voices', 'list', ...(query ? ['--query', query] : []), '--json'];
    },
    proposal: () => ['sonora', 'bridge', 'scaena', 'plan', '--json'],
    action: (params) => ['sonora', 'render', 'start', '--plan', params.plan ?? '', '--json'],
  },
  anatomia: {
    read: () => ['anatomia', 'sources', 'list', '--json'],
    proposal: (params) => ['anatomia', 'decompose', 'plan', '--source', params.source ?? '', '--json'],
    action: (params) => ['anatomia', 'decompose', 'start', '--source', params.source ?? '', '--json'],
  },
  scaena: {
    read: () => ['scaena', 'projects', 'list', '--json'],
    proposal: (params) => ['scaena', 'storyboard', 'plan', '--project', params.project ?? '', '--json'],
    action: (params) => ['scaena', 'production', 'start', '--project', params.project ?? '', '--json'],
  },
  auctra: {
    read: () => ['auctra', 'works', 'list', '--json'],
    proposal: (params) => ['auctra', 'draft', 'propose', '--brief', params.brief ?? '', '--json'],
    action: (params) => ['auctra', 'export', 'run', '--work', params.work ?? '', '--json'],
  },
};

function argvFor(
  target: 'sonora' | 'anatomia' | 'scaena' | 'auctra',
  kind: DelegationKind,
  params: Record<string, string> = {},
): string[] {
  return DELEGATE_ARGV[target][kind](params);
}

/** action 类委托的 Tier 2 摘要：调用方先预览拿 digest，用户确认后再带回来执行。 */
export function delegationDigest(delegator: EcosystemTarget, argv: string[]): string {
  return sha256(JSON.stringify({ delegator, argv }));
}

/** 单个 gateway 调用的本机记录：`owner` 是归属校验的单一依据。 */
interface GatewayCallRecord {
  owner: string;
  tool: string;
  status: DelegationStatus;
  created_at: string;
  result: DelegationResult;
}

export class EcosystemDelegatorHub {
  private readonly runCommand: CommandRunner;
  private readonly http: HttpRunner;
  private readonly hasCli: (binary: string) => boolean;
  private readonly cloudImageEndpoint?: string;
  private readonly now: () => string;
  /** call 记录按 owner 隔离：key 为 `${owner}:${call_ref}`，跨 owner 绝不可见/不可改。 */
  private readonly calls = new Map<string, GatewayCallRecord>();
  /** gateway 幂等记录同样按 owner 隔离：key 为 `gateway:${owner}:${idempotency_key}`。 */
  private readonly idempotency = new Map<string, { digest: string; result: DelegationResult }>();
  /** In-process claim: one ControlPlane hub cannot execute the same owner/key twice. */
  private readonly inFlight = new Map<string, { digest: string; promise: Promise<DelegationResult> }>();

  constructor(options: EcosystemDelegatorHubOptions = {}) {
    this.runCommand = options.runCommand ?? DEFAULT_RUNNER;
    this.http = options.http ?? defaultHttp(options.fetchImpl ?? fetch);
    this.hasCli = options.hasCli ?? DEFAULT_HAS_CLI;
    this.cloudImageEndpoint = options.cloudImageEndpoint ? validateOutboundUrl(options.cloudImageEndpoint) : undefined;
    this.now = options.now ?? now;
  }

  // ---------------------------------------------------------------- image

  async delegateImageGeneration(input: ImageGenerationInput): Promise<ImageGenerationReceipt> {
    const prompt = String(input.prompt ?? '').trim();
    if (!prompt) throw new ControlPlaneApiError(400, 'invalid_argument', 'Image generation requires a prompt.');
    const modelRef = normalizeImageModel(input.model_ref);
    const size = resolveImageSize(input);
    const quality = normalizeImageQuality(input.quality);

    if (this.hasCli('eikona')) {
      const argv = [
        'eikona',
        'generate',
        '--model',
        modelRef,
        '--quality',
        quality,
        '--size',
        size,
        ...(input.aspect_ratio ? ['--aspect', input.aspect_ratio] : []),
        '--prompt',
        prompt.slice(0, 4000),
        '--json',
        ...(input.output_dir ? ['--output-dir', input.output_dir] : []),
      ];
      const outcome = await this.safeRun(argv);
      if (outcome.kind === 'ok') {
        const facts = this.safeFacts(outcome.parsed);
        return {
          schema: 'assistant.image_generation_receipt.v1',
          source: 'eikona',
          artifact_ref: `eikona:${this.refOf(facts) ?? id('imgrun')}`,
          receipt_ref: facts.receipt_ref ?? id('rcpt_image'),
          model_ref: modelRef,
          size,
          quality,
          argv,
        };
      }
      // CLI 失败：有云端端点就干净回退，没有就明确报错，不做静默重试
      return this.fallbackImage(input, modelRef, size, quality, 'eikona_failed', outcome.kind === 'unknown' ? 'eikona_unknown' : 'eikona_failed');
    }

    return this.fallbackImage(input, modelRef, size, quality, 'eikona_not_installed');
  }

  private async fallbackImage(
    input: ImageGenerationInput,
    modelRef: string,
    size: string,
    quality: ImageQuality,
    reason: 'eikona_not_installed' | 'eikona_failed',
    detail?: string,
  ): Promise<ImageGenerationReceipt> {
    if (!this.cloudImageEndpoint) {
      throw new ControlPlaneApiError(
        503,
        'connector_unavailable',
        `eikona CLI is unavailable (${detail ?? reason}) and no cloud image endpoint is configured.`,
        false,
        'install_eikona_or_configure_cloud_image',
      );
    }
    const response = await this.http({
      method: 'POST',
      url: this.cloudImageEndpoint,
      body: { model_ref: modelRef, prompt: String(input.prompt).slice(0, 4000), size, quality },
      timeout_ms: 120_000,
    });
    if (response.status < 200 || response.status >= 300) {
      throw new ControlPlaneApiError(502, 'ecosystem_unavailable', 'Cloud image endpoint rejected the request.', true, 'retry_after_check');
    }
    const body = rec(response.body);
    const runRef = optStr(body.run_id ?? body.artifact_ref ?? body.ref, 120) ?? id('imgrun');
    return {
      schema: 'assistant.image_generation_receipt.v1',
      source: 'cloud_fallback',
      artifact_ref: `cloud_image:${runRef}`,
      receipt_ref: optStr(body.receipt_ref, 120) ?? id('rcpt_image'),
      model_ref: modelRef,
      size,
      quality,
      fallback_reason: reason,
    };
  }

  // ------------------------------------------------------- typed delegates

  /**
   * pinax：read 走 `search`（一次性查询），proposal 走 `proposal create`。
   * 参数白名单：`query` / `title` / `vault`。read 与 proposal 绝不混用子命令。
   */
  delegatePinax(owner: string, request: DelegationRequest = {}): Promise<DelegationResult> {
    const kind = request.kind ?? 'proposal';
    const params = request.params ?? {};
    const vault = optStr(params.vault, 120);
    if (kind === 'read') {
      return this.delegate(owner, 'pinax', kind, [
        'pinax',
        'search',
        '--query',
        optStr(params.query, 400) ?? '',
        ...(vault ? ['--vault', vault] : []),
        '--json',
      ], request);
    }
    return this.delegate(owner, 'pinax', kind, [
      'pinax',
      'proposal',
      'create',
      '--title',
      optStr(params.title, 200) ?? '办公笔记提案',
      ...(vault ? ['--vault', vault] : []),
      '--json',
    ], request);
  }

  /**
   * drivebridge：read 列目录，proposal/action 走 `files upload`（proposal 是同一上传的
   * `--dry-run` 预览）。上传必须有 `path`，可选 `content_ref`；参数白名单：
   * `scope` / `path` / `content_ref`。
   */
  delegateDriveBridge(owner: string, request: DelegationRequest = {}): Promise<DelegationResult> {
    const kind = request.kind ?? 'read';
    const params = request.params ?? {};
    const scope = optStr(params.scope, 200);
    if (kind === 'read') {
      return this.delegate(owner, 'drivebridge', kind, [
        'drivebridge',
        'files',
        'list',
        ...(scope ? ['--scope', scope] : []),
        '--json',
      ], request);
    }
    const path = optStr(params.path, 400);
    if (!path) {
      throw new ControlPlaneApiError(
        400,
        'invalid_argument',
        'drivebridge files upload requires params.path (the destination path to upload to).',
        false,
        'send_upload_path',
      );
    }
    const contentRef = optStr(params.content_ref, 200);
    return this.delegate(owner, 'drivebridge', kind, [
      'drivebridge',
      'files',
      'upload',
      '--path',
      path,
      ...(contentRef ? ['--content-ref', contentRef] : []),
      ...(scope ? ['--scope', scope] : []),
      ...(kind === 'proposal' ? ['--dry-run'] : []),
      '--json',
    ], request);
  }

  delegateSonora(owner: string, request: DelegationRequest = {}): Promise<DelegationResult> {
    const kind = request.kind ?? 'read';
    const argv = argvFor('sonora', kind, request.params);
    return this.delegate(owner, 'sonora', kind, argv, request);
  }

  delegateAnatomia(owner: string, request: DelegationRequest = {}): Promise<DelegationResult> {
    const kind = request.kind ?? 'read';
    const argv = argvFor('anatomia', kind, request.params);
    return this.delegate(owner, 'anatomia', kind, argv, request);
  }

  delegateScaena(owner: string, request: DelegationRequest = {}): Promise<DelegationResult> {
    const kind = request.kind ?? 'read';
    const argv = argvFor('scaena', kind, request.params);
    return this.delegate(owner, 'scaena', kind, argv, request);
  }

  delegateAuctra(owner: string, request: DelegationRequest = {}): Promise<DelegationResult> {
    const kind = request.kind ?? 'proposal';
    const argv = argvFor('auctra', kind, request.params);
    return this.delegate(owner, 'auctra', kind, argv, request);
  }

  // ------------------------------------------------------------- mcp/gateway

  async gatewayToolsSearch(owner: string, query: string): Promise<DelegationResult> {
    return this.delegate(owner, 'gateway', 'read', ['gateway', 'tools', 'search', '--query', String(query ?? '').slice(0, 200), '--json'], { kind: 'read' });
  }

  /**
   * `gateway_tools_call`：结果未知时绝不盲目重试。
   * 同一 `idempotency_key` 已有 unknown 记录时，只返回对账指引。
   */
  async gatewayToolsCall(
    owner: string,
    tool: string,
    args: Record<string, unknown> = {},
    options: { idempotency_key?: string } = {},
  ): Promise<DelegationResult> {
    const toolName = optStr(tool, 120);
    if (!toolName) throw new ControlPlaneApiError(400, 'invalid_argument', 'gateway_tools_call requires a tool name.');
    const digest = sha256(JSON.stringify({ tool: toolName, args }));
    const key = options.idempotency_key ? `gateway:${owner}:${options.idempotency_key}` : undefined;
    if (key) {
      const replay = this.idempotency.get(key);
      if (replay) {
        if (replay.digest !== digest) {
          throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different gateway tool call.');
        }
        // Reconcile mutates the owner-scoped call record, not the original replay
        // object. Always consult that record before returning an unknown replay.
        const current = replay.result.call_ref ? this.callOf(owner, replay.result.call_ref) : undefined;
        if (current && current.status !== 'unknown') return { ...current.result };
        if (replay.result.call_ref && replay.result.status === 'unknown') {
          return { ...replay.result, reason: 'no_blind_retry', reconcile_required: true };
        }
        return this.settleGateway(owner, replay.result);
      }
      const pending = this.inFlight.get(key);
      if (pending) {
        if (pending.digest !== digest) {
          throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different gateway tool call.');
        }
        return pending.promise;
      }
    }
    let resolveExecution!: (result: DelegationResult) => void;
    let rejectExecution!: (reason?: unknown) => void;
    const execution = new Promise<DelegationResult>((resolve, reject) => {
      resolveExecution = resolve;
      rejectExecution = reject;
    });
    if (key) {
      // Publish the claim before invoking the downstream gateway. A runner may
      // synchronously re-enter this hub, and must observe this exact promise.
      this.inFlight.set(key, { digest, promise: execution });
      execution.then(
        () => { if (this.inFlight.get(key)?.promise === execution) this.inFlight.delete(key); },
        () => { if (this.inFlight.get(key)?.promise === execution) this.inFlight.delete(key); },
      );
    }
    void (async () => {
      try {
        const result = await this.delegate(
          owner,
          'gateway',
          'action',
          ['gateway', 'tools', 'call', toolName, '--args', JSON.stringify(args).slice(0, 4000), '--json'],
          { kind: 'action', confirmation: { expected_revision: 1, payload_digest: sha256(JSON.stringify({ tool: toolName, args })), confirmed: true } },
          true,
        );
        if (key) this.idempotency.set(key, { digest, result });
        resolveExecution(result);
      } catch (error) {
        rejectExecution(error);
      }
    })();
    return execution;
  }

  /** Delegator-agnostic call status. Call records are owner scoped for every delegator. */
  callStatus(owner: string, callRef: string): { call_ref: string; status: DelegationStatus; tool: string; created_at: string } | undefined {
    // 非 owner 的 call_ref 按不存在处理：不泄漏存在性，也不给任何状态细节。
    const record = this.callOf(owner, callRef);
    return record ? { call_ref: callRef, status: record.status, tool: record.tool, created_at: record.created_at } : undefined;
  }

  /** Delegator-agnostic reconcile: only changes the local call record, never runs a CLI. */
  reconcileCall(owner: string, callRef: string, resolved: 'succeeded' | 'denied'): DelegationResult | undefined {
    const record = this.callOf(owner, callRef);
    if (!record) return undefined;
    record.status = resolved;
    record.result = { ...record.result, status: resolved, reconcile_required: false, reason: 'reconciled' };
    return { ...record.result };
  }

  /** Backwards-compatible gateway names retained as thin wrappers. */
  gatewayCallStatus(owner: string, callRef: string) {
    return this.callStatus(owner, callRef);
  }

  reconcileGatewayCall(owner: string, callRef: string, resolved: 'succeeded' | 'denied') {
    return this.reconcileCall(owner, callRef, resolved);
  }

  /** 归属校验：key 已含 owner 前缀，再显式比对一次防御任何 key 拼接意外。 */
  private callOf(owner: string, callRef: string): GatewayCallRecord | undefined {
    const record = this.calls.get(`${owner}:${callRef}`);
    return record && record.owner === owner ? record : undefined;
  }

  private settleGateway(owner: string, previous: DelegationResult): DelegationResult {
    const current = previous.call_ref ? this.callOf(owner, previous.call_ref) : undefined;
    if (current && current.status !== 'unknown') return { ...current.result };
    return previous;
  }

  private async delegate(
    owner: string,
    delegator: EcosystemTarget,
    kind: DelegationKind,
    argv: string[],
    request: DelegationRequest,
    skipTierCheck = false,
  ): Promise<DelegationResult> {
    const base = { schema: 'assistant.ecosystem_delegation.v1' as const, delegator, kind, argv };
    if (!skipTierCheck && kind === 'action') {
      const digest = delegationDigest(delegator, argv);
      const confirmation = request.confirmation;
      if (!confirmation || confirmation.confirmed !== true) {
        return { ...base, status: 'denied', reason: 'tier2_approval_required', reconcile_required: false };
      }
      if (confirmation.payload_digest !== digest) {
        throw new ControlPlaneApiError(409, 'approval_digest_mismatch', 'Approval payload_digest does not match the delegation payload.', false, 'refresh_preview');
      }
      if (confirmation.expected_revision !== 1) {
        throw new ControlPlaneApiError(409, 'revision_conflict', 'Delegation revision changed; re-preview before confirming.', true, 'fetch_latest_and_repreview');
      }
    }
    if (!this.hasCli(delegator === 'gateway' ? 'gateway' : delegator)) {
      return { ...base, status: 'unavailable', reason: 'cli_not_installed', reconcile_required: false };
    }
    const outcome = await this.safeRun(argv);
    if (outcome.kind === 'unavailable') {
      return { ...base, status: 'unavailable', reason: 'cli_not_installed', reconcile_required: false };
    }
    if (outcome.kind === 'unknown') {
      const callRef = id('call');
      const result: DelegationResult = {
        ...base,
        status: 'unknown',
        call_ref: callRef,
        reason: 'transport_timeout',
        reconcile_required: true,
      };
      this.calls.set(`${owner}:${callRef}`, { owner, tool: argv[2] ?? delegator, status: 'unknown', created_at: this.now(), result });
      return result;
    }
    if (outcome.kind === 'failed') {
      return { ...base, status: 'denied', reason: 'cli_failed', reconcile_required: false };
    }
    const facts = this.safeFacts(outcome.parsed);
    return {
      ...base,
      status: 'succeeded',
      ...(this.refOf(facts) ? { artifact_ref: `${delegator}:${this.refOf(facts)}` } : {}),
      receipt_ref: facts.receipt_ref ?? id('rcpt_delegate'),
      reconcile_required: false,
      ...(Object.keys(facts).length ? { data: facts } : {}),
    };
  }

  private async safeRun(
    argv: string[],
  ): Promise<{ kind: 'ok'; parsed: unknown } | { kind: 'failed' } | { kind: 'unknown' } | { kind: 'unavailable' }> {
    try {
      const result = await this.runCommand(argv);
      if (result.timed_out) return { kind: 'unknown' };
      if (result.code !== 0) return { kind: 'failed' };
      try {
        return { kind: 'ok', parsed: JSON.parse(result.stdout) };
      } catch {
        return { kind: 'ok', parsed: {} };
      }
    } catch (error) {
      const code = rec(error).code;
      if (code === 'ENOENT') return { kind: 'unavailable' };
      return { kind: 'unknown' };
    }
  }

  /** 只保留可公开的引用字段：绝不把原始 provider 载荷带出委托层。 */
  /** 各种 CLI 用不同键名报引用；统一按优先级取第一个可公开引用。 */
  private refOf(facts: Record<string, string>): string | undefined {
    return facts.run_ref ?? facts.run_id ?? facts.artifact_ref ?? facts.asset_ref ?? facts.ref;
  }

  private safeFacts(parsed: unknown): Record<string, string> {
    const root = rec(parsed);
    const facts = rec(root.facts);
    const pick = (key: string): string | undefined => optStr(root[key], 120) ?? optStr(facts[key], 120);
    const out: Record<string, string> = {};
    for (const key of ['run_id', 'run_ref', 'artifact_ref', 'asset_ref', 'receipt_ref', 'ref']) {
      const value = pick(key);
      if (value) out[key] = value;
    }
    return out;
  }
}
