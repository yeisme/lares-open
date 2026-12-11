import type { AuditChainEntry } from './chain.js';

const REDACTED = '[redacted]';
const columns = [
  'seq', 'workspace_ref', 'owner_ref', 'audit_id', 'event_type', 'aggregate_kind', 'aggregate_ref',
  'actor_json', 'summary', 'outcome', 'detail_json', 'created_at_iso', 'prev_hash', 'entry_hash',
] as const satisfies readonly (keyof AuditChainEntry)[];

const credentialName = /authorization|credential|cookie|pa_session|passw(?:or)?d|passphrase|secret|token|(?:api|private|access|signing|encryption)[_.-]?key|session[_.-]?id/i;
const sensitiveFile = /(?:^|[^\w])\.(?:ssh(?:[/\\]|\b)|env[\w.-]*)|\.(?:pem|key)\b/i;
const absolutePath = /(?:file:\/\/|^|[\s"'=(\[,:])(?:\/[^/\s]|~\/|[a-z]:[/\\]|\\\\[^\s])/i;
const credentialText = /\b(?:bearer|basic)\s+\S|\b(?:sk-|gh[pousr]_|github_pat_|AIza|xox[baprs]-|lgw_|whsec_|glpat-|AKIA)[\w-]+|\beyJ[\w-]+\.[\w-]+\.[\w-]+|-----[A-Z0-9 ]*PRIVATE KEY-----/i;
const assignment = /(?:authorization|credential|cookie|pa_session|passw(?:or)?d|passphrase|secret|token|(?:api|private|access)[_.-]?key)["']?\s*[:=]/i;

function unsafeText(value: string): boolean {
  return sensitiveFile.test(value) || absolutePath.test(value) || credentialText.test(value) || assignment.test(value);
}

const tokenCount = /^(?:(?:input|output|prompt|completion|reasoning|cached|total)_tokens|token_count)$/;
function secretField(key: string, value: unknown): boolean {
  return (credentialName.test(key) && !(typeof value === 'number' && tokenCount.test(key))) || /^\.?env$/i.test(key);
}

function redact(value: unknown, secrets: Set<string>, collect: boolean): unknown {
  function hide(raw: unknown): string {
    if (collect) {
      if (typeof raw === 'string' && raw.length) secrets.add(raw);
      else if (raw && typeof raw === 'object') Object.values(raw).forEach(hide);
    }
    return REDACTED;
  }
  function privateText(text: string): boolean {
    if (unsafeText(text)) return true;
    if (!collect) {
      for (const secret of secrets) {
        if (text.includes(secret)) return true;
      }
    }
    return false;
  }

  if (typeof value === 'string') return privateText(value) ? REDACTED : value;
  if (Array.isArray(value)) {
    // HTTP header tuples may occur inside an array of headers.
    if (value.length === 2 && typeof value[0] === 'string' && credentialName.test(value[0])) return hide(value[1]);
    return value.map(v => redact(v, secrets, collect));
  }
  if (value !== null && typeof value === 'object') {
    const fields = Object.entries(value);
    // Header arrays and file attachments commonly separate a sensitive name
    // from its value/body. Redact the pair as one unit.
    if (fields.some(([key, v]) => /^(?:name|key|header|path|file(?:name)?)$/i.test(key) && typeof v === 'string'
      && (credentialName.test(v) || unsafeText(v)))) return hide(value);
    return Object.fromEntries(fields.map(([key, v]) => {
      if (privateText(key)) return [REDACTED, hide(v)];
      return [key, secretField(key, v) ? hide(v) : redact(v, secrets, collect)];
    }));
  }
  return value;
}

export function redactAuditDetail(data: Record<string, unknown>): Record<string, unknown> {
  const secrets = new Set<string>();
  redact(data, secrets, true);
  return redact(data, secrets, false) as Record<string, unknown>;
}

function redactedRow(entry: AuditChainEntry) {
  // Discover opaque credential values first so a copied value in a summary,
  // actor label or sibling detail is also removed, independent of field order.
  const secrets = new Set<string>();
  redact(entry.actor_json, secrets, true);
  redact(entry.detail_json, secrets, true);
  return Object.fromEntries(columns.map((key) => [key, redact(entry[key], secrets, false)]));
}

export function exportAuditJsonl(entries: readonly AuditChainEntry[]): string {
  return entries.map((entry) => JSON.stringify(redactedRow(entry)) + '\n').join('');
}

function csvField(value: unknown): string {
  let text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
  // Spreadsheet consumers evaluate formulas even inside CSV quotes.
  if (/^(?:[\t\r\n]|\s*[=+@-])/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function exportAuditCsv(entries: readonly AuditChainEntry[]): string {
  const lines = [columns.join(',')];
  for (const entry of entries) {
    const row = redactedRow(entry);
    lines.push(columns.map((key) => csvField(row[key])).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}
