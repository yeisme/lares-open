import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';

const BASE_URL = (__ENV.LARES_BASE_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const AUTH_TOKEN = __ENV.LARES_AUTH_TOKEN || '';
const USER_REF = __ENV.LARES_USER_REF || 'owner';

const healthzDuration = new Trend('lares_healthz_duration', true);
const readyzDuration = new Trend('lares_readyz_duration', true);
const workbenchDuration = new Trend('lares_workbench_duration', true);
const metricsDuration = new Trend('lares_metrics_duration', true);

export const options = {
  vus: Number(__ENV.LARES_SMOKE_VUS || 10),
  duration: __ENV.LARES_SMOKE_DURATION || '30s',
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<150', 'p(99)<350'],
    lares_healthz_duration: ['p(95)<50'],
    lares_readyz_duration: ['p(95)<100'],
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

  const hRes = http.get(`${BASE_URL}/healthz`, { tags: { endpoint: 'healthz' } });
  healthzDuration.add(hRes.timings.duration);
  check(hRes, {
    'healthz status 200': (r) => r.status === 200,
    'healthz body ok': (r) => r.json('status') === 'ok',
  });

  const rRes = http.get(`${BASE_URL}/readyz`, { tags: { endpoint: 'readyz' } });
  readyzDuration.add(rRes.timings.duration);
  check(rRes, {
    'readyz status 200': (r) => r.status === 200,
    'readyz not blocked': (r) => {
      const s = r.json('status');
      return s === 'ready' || s === 'degraded';
    },
  });

  const wRes = http.get(`${BASE_URL}/v1/workbench/snapshot`, { headers, tags: { endpoint: 'workbench_snapshot' } });
  workbenchDuration.add(wRes.timings.duration);
  check(wRes, {
    'workbench snapshot status 200': (r) => r.status === 200,
  });

  const mRes = http.get(`${BASE_URL}/v1/system/metrics`, { headers, tags: { endpoint: 'metrics' } });
  metricsDuration.add(mRes.timings.duration);
  check(mRes, {
    'metrics status 200': (r) => r.status === 200,
  });

  sleep(0.2);
}
