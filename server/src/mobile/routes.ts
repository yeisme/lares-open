import { createHash, randomBytes } from 'node:crypto';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { fleetFor } from '../fleet/service.js';
import { CORS_HEADERS, jsonWithCors } from '../http/responses.js';
import {
  ALL_MOBILE_EVENT_KINDS,
  companionHubFor,
  DEFAULT_INTERRUPT_EVENTS,
  type MobileCommandAction,
  type MobileCompanionEvent,
  type MobileCompanionHub,
  type MobilePushProvider,
} from './companion-hub.js';

type TimeoutServer = { timeout(request: Request, seconds: number): void };

const DEFAULT_HEARTBEAT_MS = 15_000;
const MIN_HEARTBEAT_MS = 50;
const VALID_PROVIDERS = new Set<MobilePushProvider>(['web_push', 'apns', 'fcm']);
const VALID_COMMAND_ACTIONS = new Set<MobileCommandAction>([
  'approve',
  'reject',
  'voice_followup',
  'pause',
  'resume',
]);

function badRequest(message: string, code = 'invalid_argument'): ControlPlaneApiError {
  return new ControlPlaneApiError(400, code, message);
}

function parseNonNegativeSeq(raw: string | null): number | undefined {
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!/^\d+$/.test(trimmed)) {
    throw badRequest('since_seq / Last-Event-ID must be a non-negative integer.');
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw badRequest('since_seq / Last-Event-ID must be a non-negative integer.');
  }
  return parsed;
}

function resolveSinceSeq(request: Request, url: URL): number {
  const querySeq = parseNonNegativeSeq(url.searchParams.get('since_seq'));
  const headerSeq = parseNonNegativeSeq(request.headers.get('last-event-id'));
  if (querySeq !== undefined) return querySeq;
  if (headerSeq !== undefined) return headerSeq;
  return 0;
}

function parseLimit(raw: string | null, fallback = 100, max = 500): number {
  if (raw === null || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw badRequest('limit must be a positive integer.');
  }
  return Math.min(max, Math.floor(parsed));
}

function parseHeartbeatMs(raw: string | null): number {
  if (raw === null || raw.trim() === '') return DEFAULT_HEARTBEAT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < MIN_HEARTBEAT_MS) return DEFAULT_HEARTBEAT_MS;
  return Math.min(60_000, Math.floor(parsed));
}

function formatSseFrame(eventName: string, data: unknown, id?: number): string {
  const idLine = id !== undefined ? `id: ${id}\n` : '';
  return `${idLine}event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
}

function streamMobileEvents(
  request: Request,
  url: URL,
  server: TimeoutServer,
  hub: MobileCompanionHub,
  owner: string,
): Response {
  const sinceSeq = resolveSinceSeq(request, url);
  const heartbeatMs = parseHeartbeatMs(url.searchParams.get('heartbeat_ms'));
  let lastSentSeq = sinceSeq;
  let closed = false;
  let unsubscribe: (() => void) | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = undefined;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }
  };

  server.timeout(request, 0);

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };

      const sendEvent = (ev: MobileCompanionEvent) => {
        if (ev.seq <= lastSentSeq) return;
        lastSentSeq = ev.seq;
        write(formatSseFrame(ev.kind, ev, ev.seq));
      };

      // Subscribe before snapshotting backlog so no event between replay and live stream is lost.
      const queuedLive: MobileCompanionEvent[] = [];
      let replaying = true;
      unsubscribe = hub.subscribe(owner, (ev) => {
        if (replaying) {
          queuedLive.push(ev);
          return;
        }
        sendEvent(ev);
      });

      const backlog = hub.eventsSince(owner, sinceSeq);
      if (backlog.gap_detected) {
        write(
          formatSseFrame('sync_gap', {
            since_seq: sinceSeq,
            oldest_seq: backlog.oldest_seq,
            head_seq: backlog.head_seq,
          }),
        );
      }
      for (const ev of backlog.events) {
        sendEvent(ev);
      }
      replaying = false;
      for (const ev of queuedLive) {
        sendEvent(ev);
      }
      queuedLive.length = 0;

      heartbeatTimer = setInterval(() => {
        write(
          formatSseFrame('heartbeat', {
            head_seq: hub.headSeq(owner),
            at: new Date().toISOString(),
          }),
        );
      }, heartbeatMs);

      request.signal.addEventListener(
        'abort',
        () => {
          cleanup();
          try {
            controller.close();
          } catch {
            // Stream may already be closed.
          }
        },
        { once: true },
      );
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  });
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  const raw: unknown = await request.json().catch(() => ({}));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return raw as Record<string, unknown>;
}

function validatePushEndpoint(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048) {
    throw badRequest('endpoint must be a non-empty URL string.');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw badRequest('endpoint must be a valid URL.');
  }
  const isLocal = parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (parsed.protocol !== 'https:' && !isLocal) {
    throw badRequest('endpoint must use https.');
  }
  return parsed.toString();
}

function validatePushEvents(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw badRequest('events must be an array of mobile event kinds.');
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !ALL_MOBILE_EVENT_KINDS.has(item)) {
      throw badRequest(`Unsupported push event filter: ${String(item)}`);
    }
    out.push(item);
  }
  return out;
}

function digestCommandPayload(payload: Record<string, unknown>): string {
  const canonical = JSON.stringify({
    action: payload.action ?? null,
    target_ref: payload.target_ref ?? null,
    step_id: payload.step_id ?? null,
    message: payload.message ?? null,
    expected_digest: payload.expected_digest ?? null,
    expected_revision: payload.expected_revision ?? null,
    metadata: payload.metadata ?? null,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

async function executeMobileCommand(
  owner: string,
  control: ControlPlane,
  hub: MobileCompanionHub,
  idempotencyKey: string,
  body: Record<string, unknown>,
): Promise<Response> {
  const action = body.action;
  if (typeof action !== 'string' || !VALID_COMMAND_ACTIONS.has(action as MobileCommandAction)) {
    throw badRequest("action must be one of 'approve', 'reject', 'voice_followup', 'pause', 'resume'.");
  }
  const typedAction = action as MobileCommandAction;
  const targetRef = typeof body.target_ref === 'string' && body.target_ref.trim() ? body.target_ref.trim() : undefined;
  const stepId = typeof body.step_id === 'string' && body.step_id.trim() ? body.step_id.trim() : undefined;
  const message = typeof body.message === 'string' ? body.message.trim() : undefined;
  const expectedDigest = typeof body.expected_digest === 'string' ? body.expected_digest : undefined;
  const expectedRevision = typeof body.expected_revision === 'number' ? body.expected_revision : undefined;

  const payloadDigest = digestCommandPayload(body);
  const replayed = hub.lookupIdempotentCommand(owner, idempotencyKey, payloadDigest);
  if (replayed) {
    return jsonWithCors(replayed, { status: 200 });
  }

  let outcome: Record<string, unknown> = {};
  let eventKind: MobileCompanionEvent['kind'] = 'command_applied';
  let eventTitle = `Mobile command: ${typedAction}`;
  let eventSummary = targetRef ? `${typedAction} applied to ${targetRef}` : `${typedAction} applied`;

  if (typedAction === 'approve' || typedAction === 'reject') {
    if (!targetRef) {
      throw badRequest(`target_ref is required for '${typedAction}'.`);
    }
    const decision = typedAction === 'approve' ? 'approved' : 'denied';
    const pendingApproval = control.store.approvals.get(targetRef);
    if (pendingApproval && pendingApproval.owner_ref === owner) {
      const decided = control.decideApproval(owner, targetRef, decision, message, {
        expected_digest: expectedDigest,
        expected_revision: expectedRevision,
        idempotencyKey,
      });
      if (!decided) {
        throw new ControlPlaneApiError(409, 'approval_not_pending', 'Approval is no longer pending.');
      }
      outcome = { kind: 'approval', approval_ref: decided.ref, decision: decided.status };
    } else if (stepId) {
      const plan = await control.plans.resolveStepApproval(owner, targetRef, stepId, decision);
      outcome = { kind: 'plan_step_approval', plan_ref: plan.plan_ref, step_id: stepId, decision };
    } else {
      outcome = { kind: 'command_decision', target_ref: targetRef, decision, ...(message ? { feedback: message } : {}) };
    }
  } else if (typedAction === 'voice_followup') {
    if (!message) {
      throw badRequest("message is required for 'voice_followup'.");
    }
    const bot = targetRef ? control.store.bots.get(targetRef) : undefined;
    if (bot && bot.owner_ref === owner) {
      const sent = control.sendBotMessage(owner, bot.bot_ref, { body: message }, idempotencyKey);
      outcome = { kind: 'bot_message', bot_ref: bot.bot_ref, message_ref: sent.message.message_ref };
    } else {
      outcome = { kind: 'voice_followup', target_ref: targetRef ?? 'hub', transcript: message };
    }
    eventKind = 'swarm_message';
    eventTitle = 'Mobile voice follow-up';
    eventSummary = message.slice(0, 120);
  } else if (typedAction === 'pause' || typedAction === 'resume') {
    const nextGoalStatus = typedAction === 'pause' ? 'paused' : 'active';
    const goal = targetRef ? control.store.goals.get(targetRef) : undefined;
    const team = targetRef ? control.store.agentTeams.get(targetRef) : undefined;
    if (goal && goal.owner_ref === owner) {
      const updated = control.updateGoal(owner, goal.ref, { status: nextGoalStatus });
      outcome = { kind: 'goal', goal_ref: updated.ref, status: updated.status, paused: Boolean(updated.paused_at) };
    } else if (team && team.owner_ref === owner) {
      const updated = control.setTeamState(owner, team.team_ref, nextGoalStatus);
      outcome = { kind: 'team', team_ref: updated.team_ref, state: updated.state };
    } else {
      hub.setOwnerPaused(owner, typedAction === 'pause');
      outcome = { kind: 'hub', paused: typedAction === 'pause' };
    }
    eventKind = 'agent_status';
    eventTitle = typedAction === 'pause' ? 'Execution paused' : 'Execution resumed';
  }

  const commandId = `mcmd_${randomBytes(10).toString('hex')}`;
  const executedAt = new Date().toISOString();
  const emitted = hub.publish(owner, {
    kind: eventKind,
    source_event_type: `mobile.command.${typedAction}`,
    occurred_at: executedAt,
    title: eventTitle,
    summary: eventSummary,
    ...(targetRef ? { aggregate_ref: targetRef } : {}),
    data: {
      command_id: commandId,
      action: typedAction,
      outcome,
    },
  });

  const saved = hub.saveIdempotentCommand(owner, idempotencyKey, payloadDigest, {
    command_id: commandId,
    idempotency_key: idempotencyKey,
    action: typedAction,
    ...(targetRef ? { target_ref: targetRef } : {}),
    status: 'applied',
    executed_at: executedAt,
    event_seq: emitted.seq,
    outcome,
  });

  return jsonWithCors(saved, { status: 201 });
}

export async function dispatchMobileRoutes(
  request: Request,
  url: URL,
  owner: string,
  control: ControlPlane,
  server: TimeoutServer,
): Promise<Response | undefined> {
  const pathname = url.pathname;
  if (!pathname.startsWith('/v1/mobile/')) return undefined;

  const hub = companionHubFor(control);
  const method = request.method;

  if (method === 'GET' && pathname === '/v1/mobile/events/stream') {
    return streamMobileEvents(request, url, server, hub, owner);
  }

  if (method === 'GET' && pathname === '/v1/mobile/events') {
    const sinceSeq = resolveSinceSeq(request, url);
    const limit = parseLimit(url.searchParams.get('limit'), 100, hub.capacity);
    return jsonWithCors(hub.eventsSince(owner, sinceSeq, limit), {
      headers: { 'cache-control': 'no-store' },
    });
  }

  if (method === 'POST' && pathname === '/v1/mobile/push/subscribe') {
    const body = await readJsonObject(request);
    const rawProvider = body.provider ?? (typeof body.device_token === 'string' && !body.endpoint ? 'apns' : 'web_push');
    if (typeof rawProvider !== 'string' || !VALID_PROVIDERS.has(rawProvider as MobilePushProvider)) {
      throw badRequest("provider must be 'web_push', 'apns', or 'fcm'.");
    }
    const provider = rawProvider as MobilePushProvider;

    let endpoint: string | undefined;
    let deviceToken: string | undefined;
    let keys: { p256dh: string; auth: string } | undefined;

    if (provider === 'web_push') {
      endpoint = validatePushEndpoint(body.endpoint);
      if (body.keys !== undefined) {
        const rawKeys = body.keys && typeof body.keys === 'object' && !Array.isArray(body.keys)
          ? (body.keys as Record<string, unknown>)
          : null;
        if (!rawKeys || typeof rawKeys.p256dh !== 'string' || typeof rawKeys.auth !== 'string' || !rawKeys.p256dh || !rawKeys.auth) {
          throw badRequest('keys.p256dh and keys.auth must be non-empty strings when keys is provided.');
        }
        keys = { p256dh: rawKeys.p256dh, auth: rawKeys.auth };
      }
    } else {
      if (typeof body.device_token !== 'string' || !body.device_token.trim() || body.device_token.length > 512) {
        throw badRequest(`device_token is required for provider '${provider}'.`);
      }
      deviceToken = body.device_token.trim();
    }

    const events = validatePushEvents(body.events);
    const interruptOnly = typeof body.interrupt_only === 'boolean' ? body.interrupt_only : undefined;
    const deviceLabel = typeof body.device_label === 'string' && body.device_label.trim() ? body.device_label.trim() : undefined;

    const subscription = hub.upsertPushSubscription(owner, {
      provider,
      ...(endpoint ? { endpoint } : {}),
      ...(deviceToken ? { device_token: deviceToken } : {}),
      ...(keys ? { keys } : {}),
      ...(deviceLabel ? { device_label: deviceLabel } : {}),
      ...(events ? { events } : {}),
      ...(interruptOnly !== undefined ? { interrupt_only: interruptOnly } : {}),
    });

    return jsonWithCors(
      {
        subscription,
        count: hub.listPushSubscriptions(owner).length,
      },
      { status: 201 },
    );
  }

  if (method === 'DELETE' && pathname === '/v1/mobile/push/subscribe') {
    const body = await readJsonObject(request);
    const subscriptionId =
      (typeof body.subscription_id === 'string' && body.subscription_id.trim()) ||
      url.searchParams.get('subscription_id')?.trim() ||
      undefined;
    const endpoint =
      (typeof body.endpoint === 'string' && body.endpoint.trim()) ||
      url.searchParams.get('endpoint')?.trim() ||
      undefined;
    const deviceToken =
      (typeof body.device_token === 'string' && body.device_token.trim()) ||
      url.searchParams.get('device_token')?.trim() ||
      undefined;

    if (!subscriptionId && !endpoint && !deviceToken) {
      throw badRequest('subscription_id, endpoint, or device_token is required.');
    }

    const removed = hub.removePushSubscription(owner, {
      subscription_id: subscriptionId,
      endpoint,
      device_token: deviceToken,
    });
    return jsonWithCors({
      removed,
      count: hub.listPushSubscriptions(owner).length,
    });
  }

  if (method === 'GET' && pathname === '/v1/mobile/push/subscriptions') {
    const subscriptions = hub.listPushSubscriptions(owner);
    return jsonWithCors(
      {
        subscriptions,
        default_events: [...DEFAULT_INTERRUPT_EVENTS],
        count: subscriptions.length,
      },
      { headers: { 'cache-control': 'no-store' } },
    );
  }

  if (method === 'POST' && pathname === '/v1/mobile/pairing/ticket') {
    const body = await readJsonObject(request);
    const ttlSeconds = typeof body.ttl_seconds === 'number' ? body.ttl_seconds : undefined;
    const hostLabel = typeof body.host_label === 'string' ? body.host_label : undefined;
    const ticket = hub.createPairingTicket(owner, {
      ...(ttlSeconds !== undefined ? { ttl_seconds: ttlSeconds } : {}),
      ...(hostLabel !== undefined ? { host_label: hostLabel } : {}),
      request_origin: url.origin,
    });
    return jsonWithCors(ticket, { status: 201, headers: { 'cache-control': 'no-store' } });
  }

  const ticketGetMatch = pathname.match(/^\/v1\/mobile\/pairing\/ticket\/([^/]+)$/);
  if (method === 'GET' && ticketGetMatch) {
    const ticket = hub.getPairingTicket(owner, decodeURIComponent(ticketGetMatch[1]!));
    if (!ticket) {
      throw new ControlPlaneApiError(404, 'pairing_ticket_not_found', 'Pairing ticket was not found.');
    }
    return jsonWithCors(ticket, { headers: { 'cache-control': 'no-store' } });
  }

  const ticketConsumeMatch = pathname.match(/^\/v1\/mobile\/pairing\/ticket\/([^/]+)\/consume$/);
  if (method === 'POST' && ticketConsumeMatch) {
    const consumed = hub.consumePairingTicket(owner, decodeURIComponent(ticketConsumeMatch[1]!));
    return jsonWithCors(consumed, { headers: { 'cache-control': 'no-store' } });
  }

  if (method === 'GET' && pathname === '/v1/mobile/hosts/status') {
    const activeRuns = [...control.store.runs.values()].filter(
      (run) =>
        run.owner_ref === owner &&
        (run.status === 'accepted' || run.status === 'running' || run.status === 'waiting_approval'),
    );
    const activePanes = [...control.store.herdrPanes.values()].filter(
      (pane) => pane.owner_ref === owner && pane.state !== 'disconnected' && pane.state !== 'events_lost',
    );
    const activeAgentRefs = new Set<string>([
      ...activeRuns.map((r) => r.bot_ref ?? r.ref),
      ...activePanes.map((p) => p.agent_ref),
    ]);
    const plans = await control.plans.list(owner);
    const activePlans = plans.filter((plan) => plan.status !== 'completed' && plan.status !== 'cancelled');
    const pendingApprovals = [...control.store.approvals.values()].filter(
      (approval) => approval.owner_ref === owner && approval.status === 'pending',
    );
    const connectedMachines = fleetFor(control)
      .machines(owner)
      .filter((machine) => machine.state === 'connected').length;

    const runtimeBlocked = control.store.killSwitches.runtime === true;
    const paused = hub.isOwnerPaused(owner);

    return jsonWithCors(
      {
        host_id: hub.hostId,
        online: !runtimeBlocked,
        status: runtimeBlocked ? 'degraded' : paused ? 'paused' : 'online',
        head_seq: hub.headSeq(owner),
        active_agents: activeAgentRefs.size,
        active_plans: activePlans.length,
        pending_approvals: pendingApprovals.length,
        connected_machines: connectedMachines,
        uptime_seconds: Math.max(0, Math.floor((Date.now() - hub.startedAtMs) / 1000)),
        updated_at: new Date().toISOString(),
      },
      { headers: { 'cache-control': 'no-store' } },
    );
  }

  if (method === 'POST' && pathname === '/v1/mobile/commands') {
    const rawKey = request.headers.get('idempotency-key')?.trim();
    if (!rawKey || rawKey.length > 128) {
      throw badRequest('Idempotency-Key header is required (1-128 chars) for mobile commands.', 'idempotency_key_required');
    }
    const body = await readJsonObject(request);
    return await executeMobileCommand(owner, control, hub, rawKey, body);
  }

  return undefined;
}
