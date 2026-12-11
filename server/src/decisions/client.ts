import { setTimeout as delay } from 'node:timers/promises';
import { byokStore, maskApiKey } from '../steward/byok-store.js';
import { resolveDecisionFile } from './paths.js';
import { ControlPlaneApiError } from '../errors.js';
import {
  DECISION_EVALUATION_SCHEMA,
  type DecisionEvaluateRequest,
  DecisionEvaluateRequestSchema,
  type DecisionEvaluateResponse,
  DecisionResultItemSchema,
  type DecisionStatusResponse,
  GEMINI_DECISION_MODEL,
  GEMINI_DECISIONS_INPUT_PRICE_PER_M_USD as PRICE,
  GEMINI_DECISIONS_MAX_QUESTIONS as LIMIT,
} from '../../../packages/contracts/src/gemini-decisions.js';

export function resolveGoogleDecisionConfig(
  owner: string,
  opts: { store?: Pick<typeof byokStore, 'getRaw'>; env?: Record<string, string | undefined> } = {},
) {
  const env = opts.env ?? process.env;
  const saved = (opts.store ?? byokStore).getRaw(owner, 'google');
  const byok = saved?.enabled && saved.api_key.trim() ? saved : undefined;
  const key = (byok?.api_key ?? env.GEMINI_API_KEY ?? '').trim();
  let url: URL;
  try {
    url = new URL((byok ? byok.base_url : env.GEMINI_BASE_URL) || 'https://generativelanguage.googleapis.com');
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw Error();
    }
  } catch {
    throw new ControlPlaneApiError(400, 'invalid_base_url', 'Invalid Gemini API base URL.');
  }
  const prefix = url.pathname.replace(/\/+$/, '').replace(/\/openai$/, '').replace(/\/v1(?:beta)?$/, '');
  if (key && url.href.includes(key)) {
    throw new ControlPlaneApiError(400, 'invalid_base_url', 'Provider URLs cannot contain credentials.');
  }
  const source: DecisionStatusResponse['source'] = byok ? 'byok_google' : key ? 'env_gemini' : 'unconfigured';
  return {
    ready: !!key,
    source,
    key_hint: key.length < 5 ? key ? '••••' : null : maskApiKey(key),
    base_url: url.origin + prefix + '/v1beta',
    api_key: key,
  };
}

export type GoogleDecisionConfig = ReturnType<typeof resolveGoogleDecisionConfig>;
export type DecisionClientOptions = {
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  signal?: AbortSignal;
  pollMs?: number;
};
export type DecisionOutcome =
  | { kind: 'ok'; response: DecisionEvaluateResponse }
  | { kind: 'failed'; status: number; code: string; message: string }
  | { kind: 'unknown'; code: string; message: string };

function deadline(opts: DecisionClientOptions) {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 120_000);
  return opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
}
const unknown = (): DecisionOutcome => ({
  kind: 'unknown',
  code: 'decision_outcome_unknown',
  message: 'Gemini outcome and usage are uncertain. Reconcile before retrying.',
});
const failed = (status: number, code: string, message: string): DecisionOutcome => ({
  kind: 'failed',
  status,
  code,
  message,
});

function wireInput(input: DecisionEvaluateRequest['input']) {
  if (typeof input === 'string') return input;
  return input.map((part) => {
    if (part.type === 'text') return { text: part.text };
    if (part.type === 'artifact_ref') throw new Error('unresolved_artifact');
    const videoMetadata = part.video_metadata &&
      {
        fps: part.video_metadata.fps,
        startOffset: part.video_metadata.start_offset,
        endOffset: part.video_metadata.end_offset,
      };
    return part.type === 'inline_data'
      ? { inlineData: { mimeType: part.mime_type, data: part.data_base64 }, videoMetadata }
      : { fileData: { mimeType: part.mime_type, fileUri: part.file_uri }, videoMetadata };
  });
}

export async function evaluateDecisions(
  cfg: GoogleDecisionConfig,
  req: DecisionEvaluateRequest,
  opts: DecisionClientOptions = {},
): Promise<DecisionOutcome> {
  if (!cfg.ready) return failed(503, 'decision_unconfigured', 'Configure the Google provider first.');
  const start = Date.now();
  const model = req.model ?? GEMINI_DECISION_MODEL;
  const entries = Object.entries(req.questions);
  const batches: DecisionEvaluateRequest[] = [];
  for (let i = 0; i < entries.length; i += LIMIT) {
    const valid = DecisionEvaluateRequestSchema.safeParse({
      ...req,
      questions: Object.fromEntries(entries.slice(i, i + LIMIT)),
    });
    if (!valid.success) return failed(400, 'invalid_argument', 'Invalid decision request.');
    batches.push(valid.data);
  }
  if (!batches.length || (Array.isArray(req.input) && req.input.some((p) => p.type === 'artifact_ref'))) {
    return failed(400, 'invalid_argument', 'Decision inputs and questions must be resolved.');
  }
  const signal = deadline(opts);
  async function pass(batch: DecisionEvaluateRequest): Promise<DecisionOutcome> {
    let receivedResponse = false;
    try {
      signal.throwIfAborted();
      const res = await (opts.fetchImpl ?? fetch)(cfg.base_url + '/decisions', {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.api_key },
        body: JSON.stringify({ model, input: wireInput(batch.input), questions: batch.questions }),
      });
      receivedResponse = true;
      if (!res.ok) {
        return [400, 401, 403, 404, 413, 422, 429].includes(res.status)
          ? failed(res.status, 'decision_rejected', 'Gemini rejected the request.')
          : unknown();
      }
      const data = await res.json();
      if (JSON.stringify(data).includes(cfg.api_key)) return unknown();
      const results: DecisionEvaluateResponse['results'] = Object.create(null);
      for (const [name, question] of Object.entries(batch.questions)) {
        const item = data.results?.[name];
        const result = DecisionResultItemSchema.parse({ type: question.type, ...item });
        if (
          result.type !== question.type ||
          (result.type === 'choice' && question.type === 'choice' && !Object.hasOwn(question.criteria, result.choice))
        ) return unknown();
        results[name] = result;
      }
      const prompt = data.usageMetadata?.promptTokenCount;
      const total = data.usageMetadata?.totalTokenCount ?? prompt;
      if (
        !Number.isSafeInteger(prompt) || prompt < 0 || !Number.isSafeInteger(total) || total < prompt ||
        (data.usageMetadata.candidatesTokenCount ?? 0) !== 0
      ) return unknown();
      return {
        kind: 'ok',
        response: {
          schema: DECISION_EVALUATION_SCHEMA,
          model,
          outcome: 'ok',
          results,
          batches: 1,
          usage: {
            prompt_token_count: prompt,
            total_token_count: total,
            candidates_token_count: 0,
            estimated_cost_usd: prompt * PRICE / 1e6,
          },
          latency_ms: Date.now() - start,
          created_at: new Date().toISOString(),
        },
      };
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } };
      if (!receivedResponse && [e?.code, e?.cause?.code].includes('ECONNREFUSED')) {
        return failed(502, 'connection_refused', 'Gemini refused the connection.');
      }
      return unknown();
    }
  }
  const outcomes = await Promise.all(batches.map(pass));
  const failures = outcomes.filter((o) => o.kind !== 'ok');
  if (failures.length) {
    return failures.length !== outcomes.length || failures.some((o) => o.kind === 'unknown')
      ? unknown()
      : failures[0];
  }
  const responses = outcomes.flatMap((o) => o.kind === 'ok' ? [o.response] : []);
  const prompt = responses.reduce((sum, r) => sum + r.usage.prompt_token_count, 0);
  return {
    kind: 'ok',
    response: {
      ...responses[0],
      batches: responses.length,
      latency_ms: Date.now() - start,
      results: Object.fromEntries(responses.flatMap((r) => Object.entries(r.results))),
      usage: {
        prompt_token_count: prompt,
        total_token_count: responses.reduce((sum, r) => sum + r.usage.total_token_count, 0),
        candidates_token_count: 0,
        estimated_cost_usd: prompt * PRICE / 1e6,
      },
    },
  };
}

export async function uploadFileForDecision(
  cfg: GoogleDecisionConfig,
  input: { file: Blob | Uint8Array | string; mime_type: string },
  opts: DecisionClientOptions = {},
) {
  if (!cfg.ready) {
    throw new ControlPlaneApiError(503, 'decision_unconfigured', 'Configure the Google provider first.');
  }
  const send = opts.fetchImpl ?? fetch;
  const signal = deadline(opts);
  const auth = { 'x-goog-api-key': cfg.api_key };
  const file = typeof input.file === 'string'
    ? Bun.file(await resolveDecisionFile(input.file, input.mime_type.startsWith('video/')))
    : input.file instanceof Blob
    ? input.file
    : new Blob([Uint8Array.from(input.file)]);
  const mime = input.mime_type;
  let name: string | undefined;
  let deleted = false;
  const cleanup = async () => {
    if (!name || deleted) return;
    deleted = true;
    try {
      const res = await send(cfg.base_url + '/' + name, {
        method: 'DELETE',
        headers: auth,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok && res.status !== 404) throw Error();
    } catch {
      console.warn(JSON.stringify({ code: 'decision_file_cleanup_failed' }));
    }
  };
  try {
    const origin = new URL(cfg.base_url).origin;
    const start = await send(origin + '/upload/v1beta/files?uploadType=resumable', {
      method: 'POST',
      signal,
      redirect: 'error',
      headers: {
        ...auth,
        'content-type': 'application/json',
        'x-goog-upload-protocol': 'resumable',
        'x-goog-upload-command': 'start',
        'x-goog-upload-header-content-length': String(file.size),
        'x-goog-upload-header-content-type': mime,
      },
      body: JSON.stringify({ file: { display_name: 'Decision input' } }),
    });
    const session = start.headers.get('x-goog-upload-url');
    if (!start.ok || !session || new URL(session).origin !== origin) throw Error();
    const upload = await send(session, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { 'content-type': mime, 'x-goog-upload-command': 'upload, finalize', 'x-goog-upload-offset': '0' },
      body: file,
    });
    if (!upload.ok) throw Error();
    let resource = (await upload.json()).file;
    if (typeof resource?.name !== 'string' || !/^files\/[A-Za-z0-9_-]+$/.test(resource.name)) throw Error();
    name = resource.name;
    while (resource.state !== 'ACTIVE') {
      if (resource.state === 'FAILED') {
        throw new ControlPlaneApiError(502, 'decision_file_failed', 'Gemini could not process the file.');
      }
      await delay(opts.pollMs ?? 500, undefined, { signal });
      const r = await send(cfg.base_url + '/' + name, { method: 'GET', signal, redirect: 'error', headers: auth });
      if (!r.ok) throw Error();
      resource = await r.json();
    }
    if (typeof resource.uri !== 'string' || !resource.uri || resource.uri.includes(cfg.api_key)) throw Error();
    return { file_uri: resource.uri as string, file_name: name!, mime_type: mime, cleanup };
  } catch (e) {
    await cleanup();
    if (e instanceof ControlPlaneApiError) throw e;
    throw new ControlPlaneApiError(504, 'decision_file_unknown', 'File upload or processing could not be confirmed.');
  }
}
