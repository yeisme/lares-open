import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const BASE_URL = (__ENV.LARES_BASE_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const AUTH_TOKEN = __ENV.LARES_AUTH_TOKEN || '';
const USER_REF = __ENV.LARES_USER_REF || 'owner';

const workbenchLatency = new Trend('lares_load_workbench_ms', true);
const readyzLatency = new Trend('lares_load_readyz_ms', true);
const healthzLatency = new Trend('lares_load_healthz_ms', true);
const errorRate = new Rate('lares_load_error_rate');

export const options = {
  scenarios: {
    ramping_control_plane: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: __ENV.LARES_STAGE_1 || '20s', target: 20 },
        { duration: __ENV.LARES_STAGE_2 || '30s', target: 100 },
        { duration: __ENV.LARES_STAGE_3 || '40s', target: 200 },
        { duration: __ENV.LARES_STAGE_4 || '20s', target: 200 },
        { duration: __ENV.LARES_STAGE_5 || '15s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    http_req_duration: ['p(95)<150', 'p(99)<350'],
    http_req_failed: ['rate<0.005'],
    lares_load_error_rate: ['rate<0.005'],
    lares_load_workbench_ms: ['p(95)<150', 'p(99)<350'],
  },
};

function authHeaders() {
  const headers = { Accept: 'application/json' };
  if (AUTH_TOKEN) {
    headers.Authorization = `Bearer ${AUTH_TOKEN}`;
  } else if (USER_REF) {
    headers['X-User-Ref'] = USER_REF;
  }
  return headers;
}

export default function () {
  const headers = authHeaders();

  const responses = http.batch([
    ['GET', `${BASE_URL}/healthz`, null, { tags: { endpoint: 'healthz' } }],
    ['GET', `${BASE_URL}/readyz`, null, { tags: { endpoint: 'readyz' } }],
    ['GET', `${BASE_URL}/v1/workbench/snapshot`, null, { headers, tags: { endpoint: 'workbench_snapshot' } }],
    ['GET', `${BASE_URL}/v1/workbench/events?since=0`, null, { headers, tags: { endpoint: 'workbench_events' } }],
  ]);

  const [healthRes, readyRes, workbenchRes, eventsRes] = responses;
  healthzLatency.add(healthRes.timings.duration);
  readyzLatency.add(readyRes.timings.duration);
  workbenchLatency.add(workbenchRes.timings.duration);

  const ok = check(responses, {
    'healthz 200': () => healthRes.status === 200,
    'readyz 200': () => readyRes.status === 200,
    'workbench snapshot 200': () => workbenchRes.status === 200,
    'workbench events 200': () => eventsRes.status === 200,
  });

  errorRate.add(!ok);
  sleep(0.1);
}
