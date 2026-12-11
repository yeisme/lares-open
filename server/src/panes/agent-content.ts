import { ControlPlaneApiError } from '../errors.js';

export const AGENT_PANE_KINDS = ['agent_markdown', 'agent_table', 'agent_chart', 'agent_file_tree', 'agent_webapp'] as const;
export type AgentPaneKind = (typeof AGENT_PANE_KINDS)[number];

export const MAX_MARKDOWN_BYTES = 64 * 1024;
export const MAX_TABLE_ROWS = 200;
export const MAX_TABLE_COLS = 30;
export const MAX_TABLE_BYTES = 128 * 1024;
export const MAX_CHART_BYTES = 32 * 1024;
export const MAX_CHART_SERIES = 12;
export const MAX_CHART_POINTS = 500;
export const CHART_TYPES = ['line', 'bar', 'area', 'pie', 'scatter'] as const;

const SECRET_RE = /(?:sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|AKIA[0-9A-Z]{12,})/g;
const HTML_TAG_RE = /<\/?[a-zA-Z!][^>]*>/g;
const UNSAFE_URL_RE = /\]\(\s*(?:javascript|data|vbscript):[^)]*\)/gi;
const UNSAFE_REF_RE = /^(\s*\[[^\]]+\]:\s*)(?:javascript|data|vbscript):\S*/gim;

const bad = (msg: string) => new ControlPlaneApiError(400, 'invalid_argument', msg);

/** 去掉原始 HTML 标签与密钥；动态 HTML 只能走 webapp 沙箱 */
export function cleanText(raw: string): { text: string; stripped_html: boolean; redacted: boolean } {
  let noHtml = raw;
  for (let prev = ''; prev !== noHtml; ) {
    prev = noHtml;
    noHtml = noHtml.replace(HTML_TAG_RE, '');
  }
  noHtml = noHtml.replace(/</g, '&lt;');
  const noUrl = noHtml.replace(UNSAFE_URL_RE, '](#)').replace(UNSAFE_REF_RE, '$1#');
  const text = noUrl.replace(SECRET_RE, '[REDACTED_SECRET]');
  return { text, stripped_html: noHtml !== raw, redacted: text !== noUrl };
}

const byteLen = (v: string) => Buffer.byteLength(v);

export function validateMarkdown(content: unknown): { markdown: string; stripped_html: boolean; redacted: boolean } {
  const raw = typeof content === 'string' ? content : typeof (content as { markdown?: unknown })?.markdown === 'string' ? (content as { markdown: string }).markdown : null;
  if (raw === null) throw bad('markdown pane content must be a string or { markdown }.');
  if (byteLen(raw) > MAX_MARKDOWN_BYTES) throw bad(`markdown pane content must not exceed ${MAX_MARKDOWN_BYTES / 1024} KiB.`);
  const c = cleanText(raw);
  return { markdown: c.text, stripped_html: c.stripped_html, redacted: c.redacted };
}

export function validateTable(content: unknown): { columns: string[]; rows: Array<Array<string | number | boolean | null>>; stripped_html: boolean; redacted: boolean } {
  const c = content as { columns?: unknown; rows?: unknown } | null;
  if (!c || !Array.isArray(c.columns) || !Array.isArray(c.rows)) throw bad('table pane content must be { columns: string[], rows: any[][] }.');
  if (c.columns.length === 0 || c.columns.length > MAX_TABLE_COLS) throw bad(`table pane needs 1..${MAX_TABLE_COLS} columns.`);
  if (c.rows.length > MAX_TABLE_ROWS) throw bad(`table pane must not exceed ${MAX_TABLE_ROWS} rows.`);
  let stripped = false;
  let redacted = false;
  const cell = (v: unknown): string | number | boolean | null => {
    if (v === null || typeof v === 'number' || typeof v === 'boolean') return v;
    const t = cleanText(String(v).slice(0, 500));
    stripped ||= t.stripped_html;
    redacted ||= t.redacted;
    return t.text;
  };
  const columns = c.columns.map((x) => {
    const t = cleanText(String(x).slice(0, 80));
    stripped ||= t.stripped_html;
    return t.text;
  });
  const rows = c.rows.map((r) => {
    if (!Array.isArray(r)) throw bad('table pane rows must be arrays.');
    return columns.map((_, i) => cell(r[i] ?? null));
  });
  if (byteLen(JSON.stringify({ columns, rows })) > MAX_TABLE_BYTES) throw bad(`table pane must not exceed ${MAX_TABLE_BYTES / 1024} KiB.`);
  return { columns, rows, stripped_html: stripped, redacted };
}

export function validateChart(content: unknown): { spec: Record<string, unknown>; stripped_html: boolean } {
  const c = content as { type?: unknown; title?: unknown; x?: unknown; series?: unknown } | null;
  if (!c || typeof c !== 'object') throw bad('chart pane content must be a chart spec object.');
  if (!(CHART_TYPES as readonly unknown[]).includes(c.type)) throw bad(`chart type must be one of ${CHART_TYPES.join(', ')}.`);
  if (!Array.isArray(c.series) || c.series.length === 0 || c.series.length > MAX_CHART_SERIES) throw bad(`chart needs 1..${MAX_CHART_SERIES} series.`);
  let stripped = false;
  const label = (v: unknown, max: number) => {
    const t = cleanText(String(v ?? '').slice(0, max));
    stripped ||= t.stripped_html;
    return t.text;
  };
  const series = c.series.map((s) => {
    const item = s as { name?: unknown; data?: unknown };
    if (!Array.isArray(item.data) || item.data.length > MAX_CHART_POINTS || !item.data.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      throw bad(`chart series data must be finite numbers, at most ${MAX_CHART_POINTS} points.`);
    }
    return { name: label(item.name, 60), data: item.data as number[] };
  });
  const x = Array.isArray(c.x) ? c.x.slice(0, MAX_CHART_POINTS).map((v) => label(v, 60)) : undefined;
  const spec = { type: c.type, ...(c.title ? { title: label(c.title, 120) } : {}), ...(x ? { x } : {}), series };
  if (byteLen(JSON.stringify(spec)) > MAX_CHART_BYTES) throw bad(`chart spec must not exceed ${MAX_CHART_BYTES / 1024} KiB.`);
  return { spec, stripped_html: stripped };
}
