/** Secret stripping for import payloads. Pure: returns a clean copy and the number of dropped values. */
const SECRET_KEY = /(api[_-]?key|token|secret|password|authorization|cookie|private[_-]?key)/i;
const SECRET_FILE = /(^|\/)(\.env(\..*)?|auth\.json|auth-profiles\.json|credentials(\..*)?|secrets(\..*)?|mcp-oauth.*|mcp-tokens.*)$/i;
const SECRET_VALUES: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bpat_[A-Za-z0-9_-]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{8,}/g,
  /\bxox[A-Za-z]?-?[A-Za-z0-9-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
];
const MAX_DEPTH = 12;

export function stripSecretText(value: string): { text: string; dropped: number } {
  let text = value;
  let dropped = 0;
  for (const re of SECRET_VALUES) {
    text = text.replace(re, () => { dropped += 1; return '[redacted]'; });
  }
  return { text, dropped };
}

const present = (v: unknown) => v !== undefined && v !== null && v !== '' && v !== false;

export function stripSecrets(payload: unknown): { clean: unknown; dropped: number } {
  let dropped = 0;
  const walk = (val: unknown, depth: number): unknown => {
    if (typeof val === 'string') {
      const r = stripSecretText(val);
      dropped += r.dropped;
      return r.text;
    }
    if (depth > MAX_DEPTH) return undefined;
    if (Array.isArray(val)) return val.slice(0, 5000).map((x) => walk(x, depth + 1));
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (SECRET_KEY.test(k) || SECRET_FILE.test(k)) {
          if (present(v)) dropped += 1;
          continue;
        }
        out[k] = walk(v, depth + 1);
      }
      return out;
    }
    return val;
  };
  return { clean: walk(payload, 0), dropped };
}
