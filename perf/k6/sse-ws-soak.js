import http from 'k6/http';
import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const BASE_URL = (__ENV.LARES_BASE_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const WS_URL = __ENV.LARES_WS_URL || '';
const AUTH_TOKEN = __ENV.LARES_AUTH_TOKEN || '';
const USER_REF = __ENV.LARES_USER_REF || 'owner';

const sseResumeLatency = new Trend('lares_sse_cursor_resume_ms', true);
const sseResumeSuccess = new Rate('lares_sse_cursor_resume_ok');
const wsHeartbeats = new Counter('lares_ws_heartbeats');

export const options = {
  scenarios: {
    cursor_resume_soak: {
      executor: 'constant-vus',
      vus: Number(__ENV.LARES_SOAK_VUS || 20),
      duration: __ENV.LARES_SOAK_DURATION || '2m',
      exec: 'cursorResumeSoak',
    },
    ...(WS_URL
      ? {
          ws_heartbeat_soak: {
            executor: 'constant-vus',
            vus: Number(__ENV.LARES_WS_VUS || 5),
            duration: __ENV.LARES_SOAK_DURATION || '2m',
            exec: 'wsHeartbeatSoak',
          },
        }
      : {}),
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    lares_sse_cursor_resume_ms: ['p(95)<200'],
    lares_sse_cursor_resume_ok: ['rate>0.99'],
  },
};

function authHeaders(extra = {}) {
  const headers = { ...extra };
  if (AUTH_TOKEN) {
    headers.Authorization = `Bearer ${AUTH_TOKEN}`;
  } else if (USER_REF) {
    headers['X-User-Ref'] = USER_REF;
  }
  return headers;
}

export function cursorResumeSoak() {
  // Step 1: Fetch current cursor from /v1/events JSON snapshot
  const snapRes = http.get(`${BASE_URL}/v1/events?cursor=0`, {
    headers: authHeaders({ Accept: 'application/json' }),
    tags: { endpoint: 'events_snapshot' },
  });

  let cursor = '0';
  if (snapRes.status === 200) {
    const parsed = snapRes.json('cursor');
    if (parsed !== undefined && parsed !== null) {
      cursor = String(parsed);
    }
  }

  // Step 2: Resume from the observed cursor (verifies cursor continuity & zero-5xx)
  const resumeRes = http.get(`${BASE_URL}/v1/events?cursor=${encodeURIComponent(cursor)}`, {
    headers: authHeaders({
      Accept: 'application/json',
      'Last-Event-ID': cursor,
    }),
    tags: { endpoint: 'events_resume' },
  });
  sseResumeLatency.add(resumeRes.timings.duration);

  // Step 3: Verify workbench event stream / polling endpoint & readiness heartbeat
  const readyRes = http.get(`${BASE_URL}/readyz`, { tags: { endpoint: 'soak_readyz' } });

  const ok = check(
    { snapRes, resumeRes, readyRes },
    {
      'events snapshot 200': () => snapRes.status === 200,
      'events cursor resume 200': () => resumeRes.status === 200,
      'soak readyz 200': () => readyRes.status === 200,
    },
  );
  sseResumeSuccess.add(ok);

  sleep(1);
}

export function wsHeartbeatSoak() {
  const params = { headers: authHeaders() };
  const res = ws.connect(WS_URL, params, (socket) => {
    socket.on('open', () => {
      socket.setInterval(() => {
        socket.ping();
        wsHeartbeats.add(1);
      }, 5000);
    });

    socket.on('error', () => {
      socket.close();
    });

    socket.setTimeout(() => {
      socket.close();
    }, 15000);
  });

  check(res, {
    'ws upgrade status 101': (r) => r && r.status === 101,
  });

  sleep(1);
}
