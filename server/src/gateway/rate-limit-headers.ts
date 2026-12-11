export type QuotaProvider = 'openai' | 'anthropic' | 'google' | 'byok';
type Metric = 'requests' | 'tokens' | 'input-tokens' | 'output-tokens' | 'quota';

export interface QuotaWindow {
  provider: QuotaProvider;
  kind: Metric;
  source: 'header';
  remaining?: number;
  limit?: number;
  reset_at?: string;
}

export function quotaProvider(hostname: string): QuotaProvider {
  if (hostname === 'api.openai.com') return 'openai';
  if (hostname === 'api.anthropic.com') return 'anthropic';
  if (hostname.endsWith('.googleapis.com')) return 'google';
  return 'byok';
}

function count(raw: string | null): number | undefined {
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : undefined;
}

const unitMs: Record<string, number> = { d: 86400000, h: 3600000, m: 60000, s: 1000, ms: 1 };

function resetAt(raw: string | null, now: number, deltaSeconds: boolean): string | undefined {
  if (!raw || raw.length > 80) return undefined;
  let ms: number;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    // RateLimit-Reset is delta seconds. Compatible X-* endpoints also
    // use Unix timestamps in seconds or milliseconds.
    if (!deltaSeconds && n >= 1e12) ms = n;
    else if (!deltaSeconds && n >= 1e9) ms = n * 1000;
    else ms = now + n * 1000;
  } else if (/^(?:\d+(?:\.\d+)?(?:ms|[smhd]))+$/.test(raw)) {
    ms = now;
    for (const [, amount, unit] of raw.matchAll(/(\d+(?:\.\d+)?)(ms|[smhd])/g)) {
      ms += Number(amount) * unitMs[unit!];
    }
  } else if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(raw)) {
    ms = Date.parse(raw);
  } else {
    return undefined;
  }
  return Number.isFinite(ms) && ms >= 0 && ms <= 253402300799999 ? new Date(ms).toISOString() : undefined;
}

/** Keep each counter family together. Missing and malformed fields stay absent. */
export function parseRateLimitHeaders(provider: QuotaProvider | 'gemini', input: HeadersInit, now = Date.now()): QuotaWindow[] {
  const headers = input instanceof Headers ? input : new Headers(input);
  const windows = new Map<Metric, QuotaWindow>();
  function read(kind: Metric, prefix: string, suffix = '', delta = false) {
    if (windows.has(kind)) return;
    const remaining = count(headers.get(prefix + 'remaining' + suffix));
    const limit = count(headers.get(prefix + 'limit' + suffix));
    const reset_at = resetAt(headers.get(prefix + 'reset' + suffix), now, delta);
    if (remaining === undefined && limit === undefined && reset_at === undefined) return;
    windows.set(kind, {
      provider: provider === 'gemini' ? 'google' : provider, kind, source: 'header',
      ...(remaining !== undefined && { remaining }), ...(limit !== undefined && { limit }),
      ...(reset_at !== undefined && { reset_at }),
    });
  }
  for (const metric of ['requests', 'tokens', 'input-tokens', 'output-tokens'] as const) {
    if (provider === 'anthropic' || provider === 'byok') read(metric, `anthropic-ratelimit-${metric}-`);
    if (provider === 'google' || provider === 'gemini' || provider === 'byok') {
      read(metric, 'x-goog-ratelimit-', '-' + metric);
      read(metric, `x-goog-ratelimit-${metric}-`);
    }
    read(metric, 'x-ratelimit-', '-' + metric);
  }
  if (provider === 'google' || provider === 'gemini' || provider === 'byok') {
    read('quota', 'x-goog-quota-');
    read('quota', 'x-goog-ratelimit-');
  }
  read('quota', 'ratelimit-', '', true);
  read('quota', 'x-ratelimit-');
  return [...windows.values()];
}
