/**
 * In-house 5-field cron evaluator with IANA time zones (no dependency).
 *
 * Fields: minute hour day-of-month month day-of-week. Supports `*`, lists, ranges, steps (step on star, `1-10/3`,
 * `5/10`), month/day names, and day-of-week 0-7 (0 and 7 are Sunday).
 * Day-of-month and day-of-week use the standard (Vixie) rule: when both are restricted (neither starts with `*`) a day
 * matches if EITHER matches; if either starts with `*` the day must match BOTH.
 *
 * DST policy (documented, tested):
 * - A local wall time that does not exist (spring forward) is skipped for that day.
 * - A local wall time that occurs twice (fall back) fires only at its FIRST occurrence; it is never double-fired.
 *
 * The search walks local calendar days and only converts matching wall times to instants, so sparse expressions
 * (e.g. Feb 29) stay cheap.
 */

export class CronError extends Error {
  readonly code = 'invalid_cron';
  constructor(message: string) { super(message); this.name = 'CronError'; }
}

export type CronFields = {
  minutes: number[];
  hours: number[];
  doms: Set<number>;
  months: Set<number>;
  dows: Set<number>;
  /** field text started with `*` (Vixie rule for dom/dow combination) */
  domStar: boolean;
  dowStar: boolean;
};

export type CronTrigger = { kind: 'cron'; expr: string; timezone: string };
export type OnceTrigger = { kind: 'once'; at: string };
/** Triggers the evaluator can compute fire times for. */
export type SchedulableTrigger = CronTrigger | OnceTrigger;

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DOW_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MAX_DAYS_SCAN = 366 * 30; // covers a Feb-29-on-a-given-weekday expression (28-year cycle)
const DAY_MS = 86_400_000;

function parseValue(raw: string, label: string, names: string[] | undefined, nameBase: number): number {
  if (/^\d+$/.test(raw)) return Number(raw);
  const idx = names ? names.indexOf(raw.toLowerCase()) : -1;
  if (idx >= 0) return idx + nameBase;
  throw new CronError(`Invalid ${label} value "${raw}".`);
}

function parseField(text: string, label: string, min: number, max: number, names?: string[], nameBase = 0): number[] {
  if (!text) throw new CronError(`Empty ${label} field.`);
  const out = new Set<number>();
  for (const part of text.split(',')) {
    if (!part) throw new CronError(`Empty list item in ${label} field.`);
    const [rangeText, stepText, extra] = part.split('/');
    if (extra !== undefined) throw new CronError(`Invalid step in ${label} field "${part}".`);
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) < 1) throw new CronError(`Invalid step "${stepText}" in ${label} field.`);
      step = Number(stepText);
    }
    let lo: number;
    let hi: number;
    if (rangeText === '*') { lo = min; hi = max; }
    else if (rangeText!.includes('-')) {
      const [a, b, more] = rangeText!.split('-');
      if (more !== undefined || !a || !b) throw new CronError(`Invalid range "${rangeText}" in ${label} field.`);
      lo = parseValue(a, label, names, nameBase);
      hi = parseValue(b, label, names, nameBase);
      if (lo > hi) throw new CronError(`Range "${rangeText}" in ${label} field is reversed.`);
    } else {
      lo = parseValue(rangeText!, label, names, nameBase);
      // `5/10` means "from 5 through max, every 10"; a bare number is just that number.
      hi = stepText !== undefined ? max : lo;
    }
    if (lo < min || hi > max) throw new CronError(`${label} value out of range [${min}-${max}]: "${part}".`);
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

export function parseCron(expr: string): CronFields {
  if (typeof expr !== 'string') throw new CronError('Cron expression must be a string.');
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5 || fields[0] === '') throw new CronError('Cron expression must have exactly 5 fields: minute hour day-of-month month day-of-week.');
  const [m, h, dom, mon, dow] = fields as [string, string, string, string, string];
  const dowValues = parseField(dow, 'day-of-week', 0, 7, DOW_NAMES, 0).map((v) => (v === 7 ? 0 : v));
  return {
    minutes: parseField(m, 'minute', 0, 59),
    hours: parseField(h, 'hour', 0, 23),
    doms: new Set(parseField(dom, 'day-of-month', 1, 31)),
    months: new Set(parseField(mon, 'month', 1, 12, MONTH_NAMES, 1)),
    dows: new Set(dowValues),
    domStar: dom.startsWith('*'),
    dowStar: dow.startsWith('*'),
  };
}

// ---------------------------------------------------------------- time zones

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
    } catch {
      throw new CronError(`Unknown IANA time zone "${timeZone}".`);
    }
    formatters.set(timeZone, f);
  }
  return f;
}

export function assertTimeZone(timeZone: string): void {
  if (typeof timeZone !== 'string' || !timeZone.trim()) throw new CronError('timezone is required (IANA name, e.g. Asia/Shanghai).');
  formatterFor(timeZone);
}

type Wall = { y: number; mo: number; d: number; h: number; mi: number };

function wallAt(timeZone: string, instantMs: number): Wall {
  const parts = formatterFor(timeZone).formatToParts(new Date(instantMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? NaN);
  return { y: get('year'), mo: get('month'), d: get('day'), h: get('hour'), mi: get('minute') };
}

const wallAsUtc = (w: Wall) => Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi);

/** Offset (local - UTC, ms) in effect at the given instant. */
function offsetAt(timeZone: string, instantMs: number): number {
  const aligned = Math.floor(instantMs / 60_000) * 60_000;
  return wallAsUtc(wallAt(timeZone, aligned)) - aligned;
}

/** First instant whose local wall clock equals `w`, or undefined when the wall time does not exist (DST gap). */
function wallToInstant(timeZone: string, w: Wall, dayOffsets: [number, number]): number | undefined {
  const target = wallAsUtc(w);
  let best: number | undefined;
  for (const off of new Set(dayOffsets)) {
    const t = target - off;
    const back = wallAt(timeZone, t);
    if (back.y === w.y && back.mo === w.mo && back.d === w.d && back.h === w.h && back.mi === w.mi && (best === undefined || t < best)) best = t;
  }
  return best;
}

function dayMatches(f: CronFields, y: number, mo: number, d: number): boolean {
  if (!f.months.has(mo)) return false;
  const dowOk = f.dows.has(new Date(Date.UTC(y, mo - 1, d)).getUTCDay());
  const domOk = f.doms.has(d);
  return f.domStar || f.dowStar ? domOk && dowOk : domOk || dowOk;
}

/** Next fire strictly after `afterMs`, or undefined if the expression never fires again within the scan window. */
export function nextCronFireMs(expr: string, timeZone: string, afterMs: number, fields: CronFields = parseCron(expr)): number | undefined {
  assertTimeZone(timeZone);
  const start = wallAt(timeZone, afterMs);
  const startDay = Date.UTC(start.y, start.mo - 1, start.d);
  for (let i = 0; i < MAX_DAYS_SCAN; i += 1) {
    const day = new Date(startDay + i * DAY_MS);
    const y = day.getUTCFullYear();
    const mo = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    if (!dayMatches(fields, y, mo, d)) continue;
    const dayStart = Date.UTC(y, mo - 1, d);
    // Offsets bracketing the whole local day (at most one transition inside such a window).
    const dayOffsets: [number, number] = [offsetAt(timeZone, dayStart - DAY_MS), offsetAt(timeZone, dayStart + 2 * DAY_MS)];
    const candidates: number[] = [];
    for (const h of fields.hours) {
      for (const mi of fields.minutes) {
        const t = wallToInstant(timeZone, { y, mo, d, h, mi }, dayOffsets);
        if (t !== undefined && t > afterMs) candidates.push(t);
      }
    }
    if (candidates.length) return Math.min(...candidates);
  }
  return undefined;
}

// ---------------------------------------------------------------- triggers

export function parseOnceAt(at: string): number {
  const ms = typeof at === 'string' ? Date.parse(at) : NaN;
  if (!Number.isFinite(ms)) throw new CronError(`Invalid once.at "${String(at)}"; expected an ISO-8601 timestamp.`);
  return ms;
}

/** Throws CronError with a user-facing message when the trigger cannot be scheduled. */
export function validateSchedulable(trigger: SchedulableTrigger): void {
  if (trigger.kind === 'once') { parseOnceAt(trigger.at); return; }
  const fields = parseCron(trigger.expr);
  assertTimeZone(trigger.timezone);
  if (nextCronFireMs(trigger.expr, trigger.timezone, Date.now(), fields) === undefined) {
    throw new CronError('This cron expression never matches a real calendar date.');
  }
}

/** Next fire time (epoch ms) strictly after `afterMs`; undefined if none. */
export function nextFireMs(trigger: SchedulableTrigger, afterMs: number): number | undefined {
  if (trigger.kind === 'once') {
    const at = parseOnceAt(trigger.at);
    return at > afterMs ? at : undefined;
  }
  return nextCronFireMs(trigger.expr, trigger.timezone, afterMs);
}

/** Up to `n` upcoming ISO timestamps strictly after `from`. */
export function nextFires(trigger: SchedulableTrigger, from: Date | number, n: number): string[] {
  const out: string[] = [];
  let cursor = from instanceof Date ? from.getTime() : from;
  if (trigger.kind === 'cron') {
    const fields = parseCron(trigger.expr);
    assertTimeZone(trigger.timezone);
    for (let i = 0; i < n; i += 1) {
      const next = nextCronFireMs(trigger.expr, trigger.timezone, cursor, fields);
      if (next === undefined) break;
      out.push(new Date(next).toISOString());
      cursor = next;
    }
    return out;
  }
  const next = nextFireMs(trigger, cursor);
  if (next !== undefined && n > 0) out.push(new Date(next).toISOString());
  return out;
}
