import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';

const BASE_URL = (__ENV.LARES_BASE_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');

const indexDuration = new Trend('lares_gateway_index_ms', true);
const assetDuration = new Trend('lares_gateway_asset_ms', true);
const spaFallbackDuration = new Trend('lares_gateway_spa_fallback_ms', true);

export const options = {
  vus: Number(__ENV.LARES_STATIC_VUS || 50),
  duration: __ENV.LARES_STATIC_DURATION || '30s',
  thresholds: {
    http_req_failed: ['rate<0.001'],
    http_req_duration: ['p(95)<20', 'p(99)<50'],
    lares_gateway_index_ms: ['p(95)<20'],
    lares_gateway_asset_ms: ['p(95)<20'],
  },
};

export function setup() {
  const res = http.get(`${BASE_URL}/`);
  const body = res.body || '';
  const matches = [...body.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)];
  const assets = matches.map((m) => m[1]).slice(0, 4);
  return { assets };
}

export default function (data) {
  const indexRes = http.get(`${BASE_URL}/`, {
    headers: { 'Accept-Encoding': 'zstd, gzip' },
    tags: { asset: 'index' },
  });
  indexDuration.add(indexRes.timings.duration);
  check(indexRes, {
    'index status 200': (r) => r.status === 200,
    'index cache-control no-cache': (r) =>
      String(r.headers['Cache-Control'] || '').toLowerCase().includes('no-cache'),
  });

  const spaRes = http.get(`${BASE_URL}/workbench`, {
    headers: { 'Accept-Encoding': 'zstd, gzip' },
    tags: { asset: 'spa_fallback' },
  });
  spaFallbackDuration.add(spaRes.timings.duration);
  check(spaRes, {
    'spa fallback status 200': (r) => r.status === 200,
    'spa fallback returns html': (r) =>
      String(r.headers['Content-Type'] || '').toLowerCase().includes('text/html'),
  });

  for (const assetPath of data.assets || []) {
    const assetRes = http.get(`${BASE_URL}${assetPath}`, {
      headers: { 'Accept-Encoding': 'zstd, gzip' },
      tags: { asset: 'immutable_bundle' },
    });
    assetDuration.add(assetRes.timings.duration);
    check(assetRes, {
      'asset status 200': (r) => r.status === 200,
      'asset immutable cache': (r) =>
        String(r.headers['Cache-Control'] || '').toLowerCase().includes('immutable'),
    });
  }

  sleep(0.05);
}
