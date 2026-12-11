import { describe, expect, test } from 'bun:test';
import { appendAuditEntry, computeEntryHash, exportAuditCsv, exportAuditJsonl, GENESIS_HASH, verifyChain, type AuditPayload } from '../src/audit/index.js';
import { parseRateLimitHeaders } from '../src/gateway/rate-limit-headers.js';
import { ACTIVE_BOT, ACTIVE_RUN, chat, gatewayControlPlane } from './gateway-fixture.js';

const at = Date.parse('2026-12-06T00:00:00Z');

describe('upstream quota headers', () => {
  test('OpenAI reports separate request and token limits and compound reset durations', () => {
    expect(parseRateLimitHeaders('openai', {
      'X-Ratelimit-Remaining-Requests': '0', 'x-ratelimit-limit-requests': '20',
      'x-ratelimit-reset-requests': '1h2m3.5s', 'x-ratelimit-reset-tokens': '500ms',
      'x-ratelimit-remaining-tokens': '1200',
    }, at)).toEqual([
      { provider: 'openai', kind: 'requests', source: 'header', remaining: 0, limit: 20, reset_at: '2026-12-06T01:02:03.500Z' },
      { provider: 'openai', kind: 'tokens', source: 'header', remaining: 1200, reset_at: '2026-12-06T00:00:00.500Z' },
    ]);
  });

  test('Anthropic keeps real partial counters and ISO timestamps for distinct dimensions', () => {
    expect(parseRateLimitHeaders('anthropic', new Headers({
      'anthropic-ratelimit-requests-limit': '50', 'anthropic-ratelimit-tokens-remaining': '9',
      'anthropic-ratelimit-input-tokens-reset': '2026-12-06T02:00:00+02:00',
      'anthropic-ratelimit-output-tokens-remaining': '3',
    }), at)).toEqual([
      { provider: 'anthropic', kind: 'requests', source: 'header', limit: 50 },
      { provider: 'anthropic', kind: 'tokens', source: 'header', remaining: 9 },
      { provider: 'anthropic', kind: 'input-tokens', source: 'header', reset_at: '2026-12-06T00:00:00.000Z' },
      { provider: 'anthropic', kind: 'output-tokens', source: 'header', remaining: 3 },
    ]);
  });

  test('Gemini uses explicit Google limits or OpenAI-compatible metric headers', () => {
    const headers = {
      'x-goog-quota-limit': '100', 'x-goog-quota-remaining': '3', 'x-goog-quota-reset': '15',
      'x-ratelimit-remaining-tokens': '401', 'x-goog-quota-user': 'private@example.com',
    };
    const windows = parseRateLimitHeaders('gemini', headers, at);
    expect(windows).toEqual([
      { provider: 'google', kind: 'tokens', source: 'header', remaining: 401 },
      { provider: 'google', kind: 'quota', source: 'header', limit: 100, remaining: 3, reset_at: '2026-12-06T00:00:15.000Z' },
    ]);
    expect(parseRateLimitHeaders('google', headers, at)).toEqual(windows);
    expect(parseRateLimitHeaders('google', { 'x-goog-quota-user': 'user', 'retry-after': '12' })).toEqual([]);
  });

  test('BYOK handles relative generic resets, epoch seconds and milliseconds, and rejects malformed numbers', () => {
    expect(parseRateLimitHeaders('byok', {
      'RateLimit-Limit': '300', 'RateLimit-Remaining': '2', 'RateLimit-Reset': '20',
    }, at)).toEqual([{ provider: 'byok', kind: 'quota', source: 'header', limit: 300, remaining: 2, reset_at: '2026-12-06T00:00:20.000Z' }]);
    for (const epoch of [at, at / 1000]) {
      expect(parseRateLimitHeaders('byok', { 'X-RateLimit-Reset': String(epoch) }, at)[0]?.reset_at).toBe(new Date(at).toISOString());
    }
    for (const value of ['', ' ', '-2', '4junk', 'Infinity', '2, 9', '1e6', '9007199254740992']) {
      expect(parseRateLimitHeaders('byok', { 'x-ratelimit-remaining': value })).toEqual([]);
    }
    expect(parseRateLimitHeaders('byok', { 'x-ratelimit-reset': 'tomorrow', 'set-cookie': 'session=fixture' })).toEqual([]);
    expect(parseRateLimitHeaders('openai', {})).toEqual([]);
  });

  test('gateway captures success and 429 headers via its upstream response path, scoped to the owner and route', async () => {
    const g = gatewayControlPlane();
    try {
      let limited = false;
      g.cp.gateway.useTransport({ ...g.upstream.transport, fetchImpl: async () => Response.json({}, {
        status: limited ? 429 : 200, headers: { 'x-ratelimit-remaining-tokens': limited ? '0' : '12', 'set-cookie': 'private-marker' },
      }) });
      const t = g.cp.gateway.launch(g.owner, { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_default', wire: 'openai-chat' });
      for (const [status, remaining] of [[200, 12], [429, 0]]) {
        limited = status === 429;
        expect((await chat(t.base_url, t.token)).status).toBe(status);
        const observations = g.cp.gateway.listHeaderQuota(g.owner);
        expect(observations).toEqual([{
          route_ref: 'route_default', model_ref: 'deepseek-chat', observed_at: expect.any(String),
          windows: [{ provider: 'byok', kind: 'tokens', source: 'header', remaining }],
        }]);
      }
      expect(g.cp.gateway.listHeaderQuota('another-owner')).toEqual([]);
      g.cp.gateway.bindCredential('route_default', undefined);
      expect(g.cp.gateway.listHeaderQuota(g.owner)).toEqual([]);
    } finally {
      g.dispose();
    }
  });
});

const payload: AuditPayload = {
  workspace_ref: 'ws', owner_ref: 'owner', audit_id: 'a1', event_type: 'run.finished',
  aggregate_kind: 'run', aggregate_ref: 'r1', actor_json: { kind: 'human', ref: 'u' },
  summary: 'Done ✓', outcome: 'ok', detail_json: { z: [{ y: 2, x: 1 }], a: false },
  created_at_iso: '2026-12-06T00:00:00.000Z',
};

describe('SHA-256 audit chain', () => {
  test('matches the fixed-order UTF-8 golden vector across nested key ordering and a JSON round trip', () => {
    const first = appendAuditEntry(payload);
    expect(first.seq).toBe(1);
    expect(first.prev_hash).toBe(GENESIS_HASH);
    expect(first.entry_hash).toBe('sha256:6b5b2137f4954c497bf2bbd549eb9b1f1ec8c59c413949141034f3a233305096');
    const reordered = appendAuditEntry({ ...payload, actor_json: { ref: 'u', kind: 'human' }, detail_json: { a: false, z: [{ x: 1, y: 2 }] } });
    expect(reordered.entry_hash).toBe(first.entry_hash);
    const second = appendAuditEntry({ ...payload, audit_id: 'a2' }, first);
    expect(second.prev_hash).toBe(first.entry_hash);
    expect(second.seq).toBe(2);
    expect(verifyChain(JSON.parse(JSON.stringify([first, second])))).toEqual({ valid: true, checked: 2 });
    expect(verifyChain([])).toEqual({ valid: true, checked: 0 });
  });

  test('reports the first edited digest or broken link, and rejects gaps, duplicates, reordering and mixed tenants', () => {
    const a = appendAuditEntry(payload);
    const b = appendAuditEntry({ ...payload, audit_id: 'a2' }, a);
    const c = appendAuditEntry({ ...payload, audit_id: 'a3' }, b);
    const edited = { ...b, summary: 'changed' };
    expect(verifyChain([a, edited, c])).toEqual({
      valid: false, checked: 2, broken_at_seq: 2, expected_hash: computeEntryHash(edited), actual_hash: b.entry_hash,
    });
    expect(verifyChain([a, { ...b, prev_hash: GENESIS_HASH }, c])).toEqual({
      valid: false, checked: 2, broken_at_seq: 2, expected_hash: a.entry_hash, actual_hash: GENESIS_HASH,
    });
    for (const rows of [[a, c], [a, a], [a, c, b], [a, { ...b, owner_ref: 'other' }]]) {
      expect(verifyChain(rows)).toMatchObject({ valid: false, checked: 2, broken_at_seq: 2 });
    }
    expect(verifyChain([b])).toMatchObject({ valid: false, broken_at_seq: 1 });
    expect(verifyChain([{ ...a, seq: 0, entry_hash: '', prev_hash: '' }]).valid).toBe(false);
    expect(() => appendAuditEntry({ ...payload, workspace_ref: 'other' }, a)).toThrow();
    expect(() => appendAuditEntry({ ...payload, detail_json: { bad: NaN } })).toThrow();
    expect(verifyChain([{ ...a, detail_json: { bad: undefined } }]).valid).toBe(false);
  });
});

describe('redacted audit exports', () => {
  test('recursively removes credentials, cookies, embedded secrets and paths from both formats while retaining safe evidence', () => {
    const row = appendAuditEntry({
      ...payload, actor_json: { kind: 'human', label: 'Bearer private-bearer' },
      summary: 'upstream echoed private-access', detail_json: {
        safe: { count: 4, text: 'visible', input_tokens: 21 },
        headers: { Authorization: 'private-auth', 'set-cookie': 'private-cookie' },
        metadata: [{ name: 'X-API-Key', value: 'private-header' }, { accessToken: 'private-access' }],
        lines: ['cookie: id=private-inline; next=private-sibling', 'password="private pass"', 'credentials/dev.pem', '.ssh/id_rsa', 'keys/sign.key', '.env.local'],
        files: [{ filename: '.envrc', body: 'private-file-contents' }, 'file:///private-volume/local'],
        headerTuples: [['Cookie', 'private-tuple']], pa_session: 'private-session',
        error: 'read /srv/private-space/file.txt',
        pem: ['-----BEGIN RSA PRIVATE KEY-----', 'private-fixture-body', '-----END RSA PRIVATE KEY-----'].join('\n'),
        nested: { '/home/private-user/.ssh/config': 'private-path-value', clientSecret: 'private-secret' },
      },
    });
    for (const out of [exportAuditJsonl([row]), exportAuditCsv([row])]) {
      for (const marker of ['private', '.env', '.ssh', '.pem', '.key']) expect(out).not.toContain(marker);
      expect(out).toContain('[redacted]');
      expect(out).toContain('visible');
      expect(out).toContain(row.entry_hash);
    }
    expect(JSON.parse(exportAuditJsonl([row])).detail_json.safe.input_tokens).toBe(21);
    expect(verifyChain([row]).valid).toBe(true);
  });

  test('preserves JSONL boundaries and CSV escaping for quotes, embedded newlines and spreadsheet formulas', () => {
    const first = appendAuditEntry({ ...payload, summary: 'a,b "c"\nnext' });
    const second = appendAuditEntry({ ...payload, audit_id: 'a2', summary: '=1+1' }, first);
    const lines = exportAuditJsonl([first, second]).trimEnd().split('\n').map(line => JSON.parse(line));
    expect(lines.map(row => row.summary)).toEqual([first.summary, second.summary]);
    const csv = exportAuditCsv([first, second]);
    expect(csv).toContain('"a,b ""c""\nnext"');
    expect(csv).toContain('"\'=1+1"');
    expect(exportAuditJsonl([])).toBe('');
    expect(exportAuditCsv([]).trim().split('\n')).toHaveLength(1);
  });
});
