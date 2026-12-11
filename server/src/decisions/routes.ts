import { assertDecisionWrite, decisionMutation, readDecisionBody } from './mutation.js';
export { assertDecisionWrite, decisionMutation, readDecisionBody } from './mutation.js';
import {
  DECISION_STATUS_SCHEMA,
  type DecisionEvaluateRequest,
  DecisionEvaluateRequestSchema,
  type DecisionStatusResponse,
  GEMINI_DECISION_MODEL,
  GEMINI_DECISIONS_INPUT_PRICE_PER_M_USD,
  GEMINI_DECISIONS_MAX_QUESTIONS,
} from '../../../packages/contracts/src/gemini-decisions.js';
import { ControlPlaneApiError } from '../errors.js';
import type { ControlPlane } from '../core.js';
import { resolveExtensionFlagsFromEnv } from '../extensions/capability-gate.js';
import { assertDecisionPath } from './paths.js';
import { type BudgetReservation, gatewayBudgetLimits } from '../gateway/budget.js';
import { budgetsFor } from '../routines/budgets.js';
import { mcpClientFor } from '../http/server.js';
import {
  type DecisionClientOptions,
  type DecisionOutcome,
  evaluateDecisions,
  type GoogleDecisionConfig,
  resolveGoogleDecisionConfig,
} from './client.js';

export function decisionStatus(control: ControlPlane, owner: string): DecisionStatusResponse {
  const { ready, source, base_url, key_hint } = resolveGoogleDecisionConfig(owner);
  return {
    schema: DECISION_STATUS_SCHEMA,
    model: GEMINI_DECISION_MODEL,
    ready,
    source,
    base_url,
    key_hint,
    max_questions_per_pass: GEMINI_DECISIONS_MAX_QUESTIONS,
    input_price_per_m_usd: GEMINI_DECISIONS_INPUT_PRICE_PER_M_USD,
    output_tokens_billed: 0,
    vertical_media_enabled: resolveExtensionFlagsFromEnv().vertical_media,
    editroom_mcp_connected: mcpClientFor(control).listServers(owner).some((s) =>
      s.enabled && s.state === 'connected' && /editroom/i.test([s.preset_id, s.display_name, s.server_ref].join(' '))
    ),
    ffmpeg_available: !!Bun.which('ffmpeg') && !!Bun.which('ffprobe'),
  };
}

function recordDecisionOutcome(
  control: ControlPlane,
  owner: string,
  request: DecisionEvaluateRequest,
  outcome: DecisionOutcome,
  entryRef: string,
  hold?: BudgetReservation,
) {
  const usage = outcome.kind === 'ok' ? outcome.response.usage : undefined;
  control.usage?.recordUsage(owner, {
    entry_ref: entryRef,
    reservation_ref: hold?.reservation_ref,
    runtime_kind: 'pa_native',
    provider_ref: 'google',
    model_ref: request.model ?? GEMINI_DECISION_MODEL,
    bot_ref: request.bot_ref,
    team_ref: request.team_ref,
    run_ref: request.run_ref ?? hold?.run_ref,
    outcome: outcome.kind === 'failed' ? 'error' : outcome.kind,
    cost_state: outcome.kind === 'unknown' ? 'unknown' : 'estimated',
    ...(usage
      ? {
        input_tokens: usage.prompt_token_count,
        output_tokens: 0,
        cost_minor: Math.round(100 * usage.estimated_cost_usd!),
        currency: 'USD',
      }
      : outcome.kind === 'failed'
      ? { cost_minor: 0, currency: 'USD' }
      : {}),
  });
  if (outcome.kind !== 'ok') {
    throw new ControlPlaneApiError(
      outcome.kind === 'unknown' ? 504 : 502,
      outcome.code,
      outcome.message,
      false,
      outcome.kind === 'unknown' ? 'reconcile' : 'inspect_status',
      undefined,
      { outcome: outcome.kind, ...(outcome.kind === 'failed' && { upstream_status: outcome.status }) },
    );
  }
  return outcome.response;
}

// Reserve each forward pass before uploading its shared input. A lost response keeps its own hold.
export async function runDecisionPasses(
  control: ControlPlane,
  owner: string,
  cfg: GoogleDecisionConfig,
  refs: Pick<DecisionEvaluateRequest, 'model' | 'bot_ref' | 'team_ref' | 'run_ref'>,
  batches: DecisionEvaluateRequest['questions'][],
  prepare: () => Promise<{ input: DecisionEvaluateRequest['input']; cleanup?: () => Promise<void> }>,
  opts: DecisionClientOptions,
) {
  assertDecisionWrite(control, owner);
  budgetsFor(control).assertAllowed(owner, refs);
  const holds: (BudgetReservation | undefined)[] = [];
  const limit = gatewayBudgetLimits();
  const runRef = refs.run_ref ?? 'decision_' + crypto.randomUUID();
  const botRef = refs.bot_ref ?? 'unassigned';
  let prepared: Awaited<ReturnType<typeof prepare>> | undefined;
  try {
    for (let i = 0; i < batches.length; i++) {
      // One 262144-token context costs at most three USD cents. Other currencies use the host's configured dispatch hold.
      const configured = limit.caps || process.env.LARES_GATEWAY_BOT_DAILY_MINOR !== undefined;
      holds.push(
        configured && limit.currency === 'USD'
          ? await control.gateway.reserveBudget(
            owner,
            runRef,
            botRef,
            Math.ceil(262144 * GEMINI_DECISIONS_INPUT_PRICE_PER_M_USD / 10000),
            refs.team_ref,
          )
          : await control.gateway.reserveDispatch(owner, runRef, botRef, refs.team_ref),
      );
    }
    assertDecisionWrite(control, owner);
    prepared = await prepare();
    const input = prepared.input;
    const settled = await Promise.allSettled(batches.map(async (questions, index) => {
      assertDecisionWrite(control, owner);
      const hold = holds[index];
      const call = 'use_' + crypto.randomUUID();
      if (hold) {
        await control.gateway.reservations.draw(owner, hold.reservation_ref, limit, call, hold.reserved_minor);
      }
      const req = { ...refs, input, questions };
      const outcome = await evaluateDecisions(cfg, req, opts);
      if (hold) {
        const cost = outcome.kind === 'failed'
          ? 0
          : outcome.kind === 'ok' && hold.currency === 'USD'
          ? Math.round(100 * outcome.response.usage.estimated_cost_usd!)
          : undefined;
        await control.gateway.reservations.update(
          owner,
          hold.reservation_ref,
          (l) => l.settleCall(hold.reservation_ref, hold.reserved_minor, cost, call),
        );
      }
      return recordDecisionOutcome(control, owner, req, outcome, call, hold);
    }));
    const failures = settled.filter((r) => r.status === 'rejected');
    if (failures.length) {
      if (failures.length < settled.length) {
        throw new ControlPlaneApiError(
          504,
          'decision_outcome_unknown',
          'Decision usage may be incomplete. Reconcile before retrying.',
          false,
          'reconcile',
          undefined,
          { outcome: 'unknown' },
        );
      }
      throw (failures.find((f) => f.reason instanceof ControlPlaneApiError && f.reason.status === 504) ?? failures[0])
        .reason;
    }
    return settled.flatMap((r) => r.status === 'fulfilled' ? [r.value] : []);
  } finally {
    try {
      await prepared?.cleanup?.();
    } finally {
      await Promise.all(
        holds.flatMap((h) =>
          h
            ? [control.gateway.reservations.update(owner, h.reservation_ref, (l) => l.release(h.reservation_ref))]
            : []
        ),
      );
    }
  }
}

export async function evaluateForOwner(
  control: ControlPlane,
  owner: string,
  raw: unknown,
  key: string | undefined,
  opts: DecisionClientOptions = {},
) {
  assertDecisionWrite(control, owner);
  const valid = DecisionEvaluateRequestSchema.safeParse(raw);
  if (!valid.success) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid inputs or decision questions.');
  }
  const req = valid.data;
  return decisionMutation(control, owner, 'evaluate', key, req, async () => {
    budgetsFor(control).assertAllowed(owner, req);
    const input = typeof req.input === 'string' ? req.input : req.input.map((part) => {
      if (part.type === 'file_uri' && !/^https:\/\//i.test(part.file_uri)) {
        throw new ControlPlaneApiError(403, 'invalid_file_uri', 'Use a Gemini HTTPS file URI.');
      }
      if (part.type !== 'artifact_ref') return part;
      const metadata = control.artifacts.require(owner, part.artifact_ref);
      assertDecisionPath(metadata.title);
      const { bytes, artifact } = control.artifacts.readRawBytes(
        owner,
        part.artifact_ref,
        !!control.store.deviceLocked.get(owner),
      );
      return {
        type: 'inline_data' as const,
        mime_type: artifact.mime,
        data_base64: Buffer.from(bytes).toString('base64'),
        video_metadata: part.video_metadata,
      };
    });
    const [response] = await runDecisionPasses(
      control,
      owner,
      resolveGoogleDecisionConfig(owner),
      { bot_ref: req.bot_ref, run_ref: req.run_ref, team_ref: req.team_ref, model: req.model },
      [req.questions],
      async () => ({ input }),
      opts,
    );
    return response;
  });
}

export async function dispatchDecisionRoutes(request: Request, url: URL, owner: string, control: ControlPlane) {
  if (url.pathname === '/v1/decisions/status' && request.method === 'GET') {
    return Response.json(decisionStatus(control, owner));
  }
  if (url.pathname === '/v1/decisions/evaluate' && request.method === 'POST') {
    assertDecisionWrite(control, owner);
    return Response.json(
      await evaluateForOwner(
        control,
        owner,
        await readDecisionBody(request),
        request.headers.get('idempotency-key') ?? undefined,
        { signal: request.signal },
      ),
    );
  }
}
