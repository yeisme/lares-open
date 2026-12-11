import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ControlPlane, createServer } from '../src/core.js';
import {
  companionHubFor,
  DEFAULT_INTERRUPT_EVENTS,
  MobileCompanionHub,
  type MobileCompanionEvent,
} from '../src/mobile/companion-hub.js';

interface ParsedSseFrame {
  id?: string;
  event?: string;
  data?: unknown;
}

function parseSseFrames(chunk: string): ParsedSseFrame[] {
  const frames: ParsedSseFrame[] = [];
  const rawBlocks = chunk.split('\n\n').map((b) => b.trim()).filter(Boolean);
  for (const block of rawBlocks) {
    const frame: ParsedSseFrame = {};
    for (const line of block.split('\n')) {
      if (line.startsWith('id:')) frame.id = line.slice(3).trim();
      else if (line.startsWith('event:')) frame.event = line.slice(6).trim();
      else if (line.startsWith('data:')) {
        const raw = line.slice(5).trim();
        try {
          frame.data = JSON.parse(raw);
        } catch {
          frame.data = raw;
        }
      }
    }
    frames.push(frame);
  }
  return frames;
}

async function readSseUntil(
  res: Response,
  predicate: (frames: ParsedSseFrame[]) => boolean,
  timeoutMs = 3000,
): Promise<{ frames: ParsedSseFrame[]; cancel: () => Promise<void> }> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const frames: ParsedSseFrame[] = [];
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const remaining = Math.max(10, deadline - Date.now());
    const readPromise = reader.read();
    const timeoutPromise = new Promise<{ done: true; value: undefined }>((resolve) =>
      setTimeout(() => resolve({ done: true, value: undefined }), remaining),
    );
    const { done, value } = await Promise.race([readPromise, timeoutPromise]);
    if (value) {
      buffer += decoder.decode(value, { stream: true });
      const lastSep = buffer.lastIndexOf('\n\n');
      if (lastSep >= 0) {
        const ready = buffer.slice(0, lastSep + 2);
        buffer = buffer.slice(lastSep + 2);
        frames.push(...parseSseFrames(ready));
      }
      if (predicate(frames)) break;
    }
    if (done) break;
  }

  return {
    frames,
    cancel: async () => {
      try {
        await reader.cancel();
      } catch {
        // Ignore already-closed reader.
      }
    },
  };
}

describe('Wave 4C Mobile Companion Bridge (/v1/mobile/*)', () => {
  let cp: ControlPlane;
  let srv: ReturnType<typeof createServer>;
  const owner = 'owner_w4c_mobile';

  beforeAll(() => {
    cp = new ControlPlane();
    srv = createServer(cp, 0);
  });

  afterAll(() => {
    srv.stop();
  });

  const baseUrl = () => `http://127.0.0.1:${srv.port}`;

  test('monotonic event ring enforces capacity, detects gaps, and bridges ControlPlane events', () => {
    const smallHub = new MobileCompanionHub({ capacity: 3 });
    for (let i = 1; i <= 5; i += 1) {
      const ev = smallHub.publish('owner_ring', {
        kind: 'agent_status',
        title: `Event ${i}`,
        summary: `Step ${i}`,
      });
      expect(ev.seq).toBe(i);
    }

    const res = smallHub.eventsSince('owner_ring', 1);
    expect(res.head_seq).toBe(5);
    expect(res.oldest_seq).toBe(3);
    expect(res.gap_detected).toBe(true);
    expect(res.events.map((e) => e.seq)).toEqual([3, 4, 5]);

    const noGap = smallHub.eventsSince('owner_ring', 3);
    expect(noGap.gap_detected).toBe(false);
    expect(noGap.events.map((e) => e.seq)).toEqual([4, 5]);

    // Real ControlPlane event bridging into companionHubFor(cp)
    const hub = companionHubFor(cp);
    const beforeHead = hub.headSeq(owner);
    cp.store.emit(
      'approval.created',
      'apr_test_bridge_1',
      { owner_ref: owner, run_ref: 'run_bridge_1' },
      { preview_title: 'Deploy production build', risk_tier: 2 },
    );
    const after = hub.eventsSince(owner, beforeHead);
    expect(after.events.length).toBe(1);
    expect(after.events[0]?.kind).toBe('approval_required');
    expect(after.events[0]?.priority).toBe('interrupt');
    expect(after.events[0]?.aggregate_ref).toBe('apr_test_bridge_1');
  });

  test('SSE stream replays backlog by since_seq and Last-Event-ID, pushes live events, and sends heartbeats', async () => {
    const streamOwner = 'owner_w4c_sse';
    const hub = companionHubFor(cp);

    const e1 = hub.publish(streamOwner, { kind: 'agent_status', title: 'Started', summary: 'Agent started' });
    const e2 = hub.publish(streamOwner, { kind: 'plan_ready', title: 'Plan ready', summary: '3 steps queued' });
    const e3 = hub.publish(streamOwner, { kind: 'approval_required', title: 'Approve', summary: 'Tier 2 gate' });
    expect([e1.seq, e2.seq, e3.seq]).toEqual([1, 2, 3]);

    // 1. Resume with ?since_seq=1 -> should immediately replay seq 2 & 3, then receive live seq 4 + heartbeat
    const ac1 = new AbortController();
    const streamRes1 = await fetch(`${baseUrl()}/v1/mobile/events/stream?since_seq=1&heartbeat_ms=80`, {
      headers: { 'x-user-ref': streamOwner },
      signal: ac1.signal,
    });
    expect(streamRes1.status).toBe(200);
    expect(streamRes1.headers.get('content-type')).toContain('text/event-stream');

    setTimeout(() => {
      hub.publish(streamOwner, { kind: 'task_completed', title: 'Done', summary: 'All tests passed' });
    }, 40);

    const { frames: frames1, cancel: cancel1 } = await readSseUntil(
      streamRes1,
      (list) => list.some((f) => f.id === '4') && list.some((f) => f.event === 'heartbeat'),
      3000,
    );
    ac1.abort();
    await cancel1();

    const eventFrames1 = frames1.filter((f) => f.event !== 'heartbeat');
    expect(eventFrames1.map((f) => Number(f.id))).toEqual([2, 3, 4]);
    expect(eventFrames1.map((f) => f.event)).toEqual(['plan_ready', 'approval_required', 'task_completed']);
    expect(frames1.some((f) => f.event === 'heartbeat')).toBe(true);

    // 2. Resume with Last-Event-ID: 2 -> should replay seq 3 & 4
    const ac2 = new AbortController();
    const streamRes2 = await fetch(`${baseUrl()}/v1/mobile/events/stream`, {
      headers: { 'x-user-ref': streamOwner, 'last-event-id': '2' },
      signal: ac2.signal,
    });
    expect(streamRes2.status).toBe(200);
    const { frames: frames2, cancel: cancel2 } = await readSseUntil(
      streamRes2,
      (list) => list.filter((f) => f.event !== 'heartbeat').length >= 2,
      2000,
    );
    ac2.abort();
    await cancel2();

    expect(frames2.map((f) => Number(f.id))).toEqual([3, 4]);

    // 3. Polling fallback GET /v1/mobile/events?since_seq=2&limit=1
    const poll1 = await fetch(`${baseUrl()}/v1/mobile/events?since_seq=2&limit=1`, {
      headers: { 'x-user-ref': streamOwner },
    });
    expect(poll1.status).toBe(200);
    const poll1Body = (await poll1.json()) as {
      events: MobileCompanionEvent[];
      head_seq: number;
      next_seq: number;
      truncated: boolean;
    };
    expect(poll1Body.events.map((e) => e.seq)).toEqual([3]);
    expect(poll1Body.head_seq).toBe(4);
    expect(poll1Body.next_seq).toBe(3);
    expect(poll1Body.truncated).toBe(true);

    // Polling with Last-Event-ID header
    const poll2 = await fetch(`${baseUrl()}/v1/mobile/events`, {
      headers: { 'x-user-ref': streamOwner, 'last-event-id': '3' },
    });
    expect(poll2.status).toBe(200);
    const poll2Body = (await poll2.json()) as { events: MobileCompanionEvent[]; next_seq: number };
    expect(poll2Body.events.map((e) => e.seq)).toEqual([4]);
    expect(poll2Body.next_seq).toBe(4);
  });

  test('push subscriptions CRUD defaults to interrupt-first events and supports Web Push, APNs, and FCM', async () => {
    const pushOwner = 'owner_w4c_push';

    // Subscribe Web Push with default interrupt-first filter
    const webSubRes = await fetch(`${baseUrl()}/v1/mobile/push/subscribe`, {
      method: 'POST',
      headers: { 'x-user-ref': pushOwner, 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'web_push',
        endpoint: 'https://push.example.com/sub/abc123',
        keys: { p256dh: 'BOr7_test_p256dh_key', auth: 'test_auth_secret' },
        device_label: 'iPhone 16 Pro',
      }),
    });
    expect(webSubRes.status).toBe(201);
    const webSubBody = (await webSubRes.json()) as {
      subscription: { subscription_id: string; provider: string; events: string[]; interrupt_only: boolean };
      count: number;
    };
    expect(webSubBody.count).toBe(1);
    expect(webSubBody.subscription.provider).toBe('web_push');
    expect(webSubBody.subscription.events).toEqual([...DEFAULT_INTERRUPT_EVENTS]);
    expect(webSubBody.subscription.interrupt_only).toBe(true);

    // Subscribe APNs with custom events
    const apnsRes = await fetch(`${baseUrl()}/v1/mobile/push/subscribe`, {
      method: 'POST',
      headers: { 'x-user-ref': pushOwner, 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'apns',
        device_token: 'apns_device_token_hex_001',
        events: ['approval_required', 'agent_blocked'],
      }),
    });
    expect(apnsRes.status).toBe(201);
    const apnsBody = (await apnsRes.json()) as { subscription: { subscription_id: string; events: string[] }; count: number };
    expect(apnsBody.count).toBe(2);
    expect(apnsBody.subscription.events).toEqual(['approval_required', 'agent_blocked']);

    // List subscriptions
    const listRes = await fetch(`${baseUrl()}/v1/mobile/push/subscriptions`, {
      headers: { 'x-user-ref': pushOwner },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      subscriptions: Array<{ subscription_id: string }>;
      default_events: string[];
      count: number;
    };
    expect(listBody.count).toBe(2);
    expect(listBody.default_events).toEqual([...DEFAULT_INTERRUPT_EVENTS]);

    // Delete by subscription_id
    const delRes = await fetch(`${baseUrl()}/v1/mobile/push/subscribe`, {
      method: 'DELETE',
      headers: { 'x-user-ref': pushOwner, 'content-type': 'application/json' },
      body: JSON.stringify({ subscription_id: webSubBody.subscription.subscription_id }),
    });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { removed: boolean; count: number };
    expect(delBody.removed).toBe(true);
    expect(delBody.count).toBe(1);

    // Delete by device_token via query param
    const delApns = await fetch(
      `${baseUrl()}/v1/mobile/push/subscribe?device_token=${encodeURIComponent('apns_device_token_hex_001')}`,
      {
        method: 'DELETE',
        headers: { 'x-user-ref': pushOwner },
      },
    );
    expect(delApns.status).toBe(200);
    expect(((await delApns.json()) as { removed: boolean; count: number }).count).toBe(0);
  });

  test('pairing ticket returns dual-transport E2EE metadata, redacts host paths, and enforces one-time & expiry', async () => {
    const pairOwner = 'owner_w4c_pair';
    const ticketRes = await fetch(`${baseUrl()}/v1/mobile/pairing/ticket`, {
      method: 'POST',
      headers: { 'x-user-ref': pairOwner, 'content-type': 'application/json' },
      body: JSON.stringify({
        ttl_seconds: 120,
        host_label: '/Users/secret-owner/private/workspace',
      }),
    });
    expect(ticketRes.status).toBe(201);
    const ticket = (await ticketRes.json()) as {
      ticket_id: string;
      one_time: boolean;
      status: string;
      expires_at: string;
      ttl_seconds: number;
      lan_direct: string;
      e2ee_relay: string;
      fingerprint: string;
      e2ee_public_key: string;
      host_label: string;
    };

    expect(ticket.ticket_id.startsWith('ptk_')).toBe(true);
    expect(ticket.one_time).toBe(true);
    expect(ticket.status).toBe('active');
    expect(ticket.ttl_seconds).toBe(120);
    expect(ticket.lan_direct).toContain('http://127.0.0.1:');
    expect(ticket.e2ee_relay).toContain(`/e2ee/${ticket.ticket_id}`);
    expect(ticket.fingerprint.startsWith('sha256:')).toBe(true);
    expect(ticket.e2ee_public_key.length).toBeGreaterThan(20);
    // Redacted: no host absolute path leaked anywhere in payload
    expect(ticket.host_label).toBe('Lares Host');
    const serialized = JSON.stringify(ticket);
    expect(serialized).not.toContain('/Users/');
    expect(serialized).not.toContain('/home/');

    // One-time consumption succeeds once, second attempt fails with 409
    const consume1 = await fetch(`${baseUrl()}/v1/mobile/pairing/ticket/${encodeURIComponent(ticket.ticket_id)}/consume`, {
      method: 'POST',
      headers: { 'x-user-ref': pairOwner },
    });
    expect(consume1.status).toBe(200);
    expect(((await consume1.json()) as { status: string }).status).toBe('used');

    const consume2 = await fetch(`${baseUrl()}/v1/mobile/pairing/ticket/${encodeURIComponent(ticket.ticket_id)}/consume`, {
      method: 'POST',
      headers: { 'x-user-ref': pairOwner },
    });
    expect(consume2.status).toBe(409);

    // Expiry check via hub clock
    const hub = companionHubFor(cp);
    const t0 = 1_700_000_000_000;
    const expiring = hub.createPairingTicket(pairOwner, { ttl_seconds: 30, nowMs: t0 });
    expect(hub.getPairingTicket(pairOwner, expiring.ticket_id, t0 + 10_000)?.status).toBe('active');
    expect(hub.getPairingTicket(pairOwner, expiring.ticket_id, t0 + 31_000)?.status).toBe('expired');
    expect(() => hub.consumePairingTicket(pairOwner, expiring.ticket_id, t0 + 31_000)).toThrow(/expired/i);
  });

  test('hosts/status reflects online state, active plans, head_seq, and pause state', async () => {
    const statusOwner = 'owner_w4c_status';
    await cp.plans.create(statusOwner, {
      thread_key: 'bot:mobile_status',
      owner_ref: statusOwner,
      title: 'Mobile release checklist',
      cli_adapter: { runtime_ref: 'rt_herdr_core', kind: 'herdr_core', plan_support: 'orchestrated' },
      steps: [{ step_id: 's1', title: 'Build artifacts', status: 'pending' }],
    });

    const statusRes = await fetch(`${baseUrl()}/v1/mobile/hosts/status`, {
      headers: { 'x-user-ref': statusOwner },
    });
    expect(statusRes.status).toBe(200);
    const body = (await statusRes.json()) as {
      host_id: string;
      online: boolean;
      status: string;
      head_seq: number;
      active_agents: number;
      active_plans: number;
      pending_approvals: number;
    };
    expect(body.host_id.startsWith('hub_')).toBe(true);
    expect(body.online).toBe(true);
    expect(body.status).toBe('online');
    expect(body.active_plans).toBeGreaterThanOrEqual(1);
    expect(typeof body.head_seq).toBe('number');
  });

  test('POST /v1/mobile/commands enforces Idempotency-Key replay, detects conflicts, and executes actions', async () => {
    const cmdOwner = 'owner_w4c_cmd';
    const hub = companionHubFor(cp);

    // 1. Missing Idempotency-Key -> 400
    const missingKeyRes = await fetch(`${baseUrl()}/v1/mobile/commands`, {
      method: 'POST',
      headers: { 'x-user-ref': cmdOwner, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'voice_followup', message: 'Summarize progress' }),
    });
    expect(missingKeyRes.status).toBe(400);
    const missingErr = (await missingKeyRes.json()) as { error: { code: string } };
    expect(missingErr.error.code).toBe('idempotency_key_required');

    // 2. Execute voice_followup with Idempotency-Key
    const beforeSeq = hub.headSeq(cmdOwner);
    const payload = { action: 'voice_followup', message: 'Please run the smoke tests next' };
    const firstRes = await fetch(`${baseUrl()}/v1/mobile/commands`, {
      method: 'POST',
      headers: {
        'x-user-ref': cmdOwner,
        'content-type': 'application/json',
        'idempotency-key': 'outbox-msg-001',
      },
      body: JSON.stringify(payload),
    });
    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as {
      command_id: string;
      replayed: boolean;
      event_seq: number;
      action: string;
    };
    expect(firstBody.replayed).toBe(false);
    expect(firstBody.event_seq).toBe(beforeSeq + 1);
    expect(firstBody.action).toBe('voice_followup');

    // 3. Replay identical request with same Idempotency-Key -> returns same result, no new event emitted
    const replayRes = await fetch(`${baseUrl()}/v1/mobile/commands`, {
      method: 'POST',
      headers: {
        'x-user-ref': cmdOwner,
        'content-type': 'application/json',
        'idempotency-key': 'outbox-msg-001',
      },
      body: JSON.stringify(payload),
    });
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as {
      command_id: string;
      replayed: boolean;
      event_seq: number;
    };
    expect(replayBody.replayed).toBe(true);
    expect(replayBody.command_id).toBe(firstBody.command_id);
    expect(replayBody.event_seq).toBe(firstBody.event_seq);
    expect(hub.headSeq(cmdOwner)).toBe(beforeSeq + 1);

    // 4. Same Idempotency-Key with different payload -> 409 conflict
    const conflictRes = await fetch(`${baseUrl()}/v1/mobile/commands`, {
      method: 'POST',
      headers: {
        'x-user-ref': cmdOwner,
        'content-type': 'application/json',
        'idempotency-key': 'outbox-msg-001',
      },
      body: JSON.stringify({ action: 'pause' }),
    });
    expect(conflictRes.status).toBe(409);
    const conflictErr = (await conflictRes.json()) as { error: { code: string } };
    expect(conflictErr.error.code).toBe('idempotency_conflict');

    // 5. Pause & Resume real Goal via mobile commands
    const goal = cp.createGoal(cmdOwner, {
      title: 'Ship Wave 4C mobile bridge',
      success_criteria: 'All mobile companion endpoints pass verification',
    });
    const pauseRes = await fetch(`${baseUrl()}/v1/mobile/commands`, {
      method: 'POST',
      headers: {
        'x-user-ref': cmdOwner,
        'content-type': 'application/json',
        'idempotency-key': 'outbox-pause-goal',
      },
      body: JSON.stringify({ action: 'pause', target_ref: goal.ref }),
    });
    expect(pauseRes.status).toBe(201);
    expect(Boolean(cp.getGoal(cmdOwner, goal.ref)?.paused_at)).toBe(true);

    const resumeRes = await fetch(`${baseUrl()}/v1/mobile/commands`, {
      method: 'POST',
      headers: {
        'x-user-ref': cmdOwner,
        'content-type': 'application/json',
        'idempotency-key': 'outbox-resume-goal',
      },
      body: JSON.stringify({ action: 'resume', target_ref: goal.ref }),
    });
    expect(resumeRes.status).toBe(201);
    expect(Boolean(cp.getGoal(cmdOwner, goal.ref)?.paused_at)).toBe(false);
  });
});
