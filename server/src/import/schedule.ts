/** Tolerant schedule reading for imported routines. Times are interpreted as UTC and say so in the label. */
export interface ScheduleReading { label: string; next_at?: string; note?: string; unsupported?: string }

function fieldMatcher(spec: string, min: number, max: number): ((n: number) => boolean) | undefined {
  const allowed = new Set<number>();
  for (const part of spec.split(',')) {
    const m = part.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/);
    if (!m) return undefined;
    const step = m[2] ? Number(m[2]) : 1;
    if (step < 1) return undefined;
    let lo = min;
    let hi = max;
    if (m[1] !== '*') {
      const [a, b] = m[1]!.split('-');
      lo = Number(a);
      hi = b === undefined ? (m[2] ? max : lo) : Number(b);
    }
    if (lo < min || hi > max || lo > hi) return undefined;
    for (let n = lo; n <= hi; n += step) allowed.add(n);
  }
  return (n) => allowed.has(n);
}

export function nextCron(expr: string, from: Date): Date | undefined {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return undefined;
  const minute = fieldMatcher(f[0]!, 0, 59);
  const hour = fieldMatcher(f[1]!, 0, 23);
  const dom = fieldMatcher(f[2]!, 1, 31);
  const month = fieldMatcher(f[3]!, 1, 12);
  const dow = fieldMatcher(f[4]!.replace(/7/g, '0'), 0, 6);
  if (!minute || !hour || !dom || !month || !dow) return undefined;
  const t = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), from.getUTCHours(), from.getUTCMinutes() + 1));
  for (let i = 0; i < 60 * 24 * 370; i += 1) {
    if (month(t.getUTCMonth() + 1) && dom(t.getUTCDate()) && dow(t.getUTCDay()) && hour(t.getUTCHours()) && minute(t.getUTCMinutes())) return t;
    t.setUTCMinutes(t.getUTCMinutes() + 1);
  }
  return undefined;
}

const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

function everyMs(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  if (typeof v === 'string') {
    const m = v.trim().match(/^(?:every\s+)?(\d+)\s*(s|m|h|d|w)/i);
    if (m) return Number(m[1]) * UNIT_MS[m[2]!.toLowerCase()]!;
  }
  return undefined;
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** Accepts a cron string, `every 30m`, an ISO instant, or an object using the usual field names. */
export function readSchedule(raw: unknown, now: Date): ScheduleReading {
  const unsupported = (why: string): ScheduleReading => ({ label: 'unknown', unsupported: why });
  if (raw === undefined || raw === null || raw === '') return unsupported('no schedule');
  const o = rec(raw);
  if (typeof raw === 'object' && !Array.isArray(raw) && (o.rule !== undefined || o.event !== undefined || o.on !== undefined || o.trigger_type === 'event')) {
    return unsupported('event-triggered routines have no counterpart');
  }
  const tz = str(o.timezone) ?? str(o.tz);
  const cron = typeof raw === 'string' ? raw : str(o.cron) ?? str(o.expr) ?? str(o.expression) ?? str(o.cron_expr);
  const at = str(o.at) ?? str(o.run_at) ?? str(o.runAt);
  const interval = everyMs(o.every_ms ?? o.everyMs ?? o.every ?? o.interval) ?? (typeof o.interval_minutes === 'number' ? o.interval_minutes * 60_000 : undefined) ?? (typeof raw === 'string' ? everyMs(raw) : undefined);
  const tzNote = tz && tz.toUpperCase() !== 'UTC' ? `timezone ${tz} is not applied; times are read as UTC` : undefined;
  if (cron && cron.trim().split(/\s+/).length === 5) {
    const next = nextCron(cron, now);
    if (!next) return unsupported(`cron "${cron}" is not understood`);
    return { label: `cron ${cron.trim()}`, next_at: next.toISOString(), ...(tzNote ? { note: tzNote } : {}) };
  }
  if (interval && interval >= 60_000) {
    return { label: `every ${Math.round(interval / 60_000)} min`, next_at: new Date(now.getTime() + interval).toISOString() };
  }
  const atRaw = at ?? (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(raw) ? raw : undefined);
  if (atRaw) {
    const t = Date.parse(atRaw);
    if (Number.isNaN(t)) return unsupported('one-time instant is not understood');
    if (t <= now.getTime()) return unsupported('one-time instant is in the past');
    return { label: `once at ${new Date(t).toISOString()}`, next_at: new Date(t).toISOString() };
  }
  return unsupported('schedule is not understood');
}
