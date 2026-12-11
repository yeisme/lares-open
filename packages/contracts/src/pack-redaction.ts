const SENSITIVE_KEY_RE =
  /^(?:.*(?:api[_-]?key|bot[_-]?token|webhook[_-]?secret|secret|password|passwd|auth[_-]?token|access[_-]?token|refresh[_-]?token|chat[_-]?id|host[_-]?path|file[_-]?path|workspace[_-]?path|home[_-]?dir|cwd).*)$/i;

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strictly strip API keys, bot tokens, Telegram chat IDs, webhook secrets, and raw host file paths
 * from exported text before serializing a portable `lares.pack.v1` JSON.
 */
export function sanitizeExportText(raw: string, knownSecrets: ReadonlySet<string> = new Set()): string {
  let text = raw;

  // 1. Strip exact owner secrets / chat IDs collected from runtime stores (longest first)
  const ordered = [...knownSecrets]
    .map((s) => s.trim())
    .filter((s) => s.length >= 4)
    .sort((a, b) => b.length - a.length);
  for (const secret of ordered) {
    text = text.replace(new RegExp(escapeRegExp(secret), 'g'), '[REDACTED]');
  }

  // 2. Provider API keys & bearer tokens
  text = text.replace(/\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_API_KEY]');
  text = text.replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[REDACTED_API_KEY]');
  text = text.replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g, '[REDACTED_API_KEY]');
  text = text.replace(/\bgithub_pat_[A-Za-z0-9_]{16,}\b/g, '[REDACTED_API_KEY]');
  text = text.replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[REDACTED_TOKEN]');
  text = text.replace(/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_API_KEY]');
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [REDACTED]');

  // 3. Telegram bot tokens & webhook/routine secrets
  text = text.replace(/\b\d{6,12}:[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_BOT_TOKEN]');
  text = text.replace(/\b(?:rtk|whsec)_[A-Za-z0-9_-]{6,}\b/g, '[REDACTED_SECRET]');

  // 4. Telegram chat IDs (explicit labels and -100... supergroup IDs)
  text = text.replace(
    /((?:telegram[_-]?chat[_-]?id|allowed[_-]?chat[_-]?ids?|chat[_-]?id)\s*[:=]\s*["'[]?\s*)(-?\d{5,}(?:\s*,\s*-?\d{5,})*)/gi,
    '$1[REDACTED_CHAT_ID]',
  );
  text = text.replace(/(^|[\s"'`([,=:])(-100\d{7,})(?=$|[\s"'`),\]])/g, '$1[REDACTED_CHAT_ID]');

  // 5. Labeled key/token/secret assignments
  text = text.replace(
    /(\b(?:api[_-]?key|bot[_-]?token|webhook[_-]?secret|secret[_-]?token|access[_-]?token|auth[_-]?token|client[_-]?secret|password|secret)\b\s*[:=]\s*["']?)([^\s"'`,;)}\]]+)/gi,
    '$1[REDACTED]',
  );

  // 6. Raw host file paths (macOS/Linux absolute paths, ~/ paths, Windows drive paths)
  text = text.replace(
    /(?:\/Users\/|\/home\/|\/root\/|\/var\/|\/etc\/|\/opt\/|\/tmp\/|\/private\/)[^\s"'`,;)}\]]+/g,
    '[REDACTED_PATH]',
  );
  text = text.replace(/~\/[^\s"'`,;)}\]]+/g, '[REDACTED_PATH]');
  text = text.replace(/\b[A-Za-z]:\\(?:[^\s"'`,;)}\]]+)/g, '[REDACTED_PATH]');

  return text;
}

export function sanitizePackValue(value: unknown, knownSecrets: ReadonlySet<string> = new Set()): unknown {
  if (typeof value === 'string') return sanitizeExportText(value, knownSecrets);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizePackValue(item, knownSecrets)).filter((item) => item !== undefined);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '__proto__' || SENSITIVE_KEY_RE.test(k)) continue;
      const cleaned = sanitizePackValue(v, knownSecrets);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }
  return undefined;
}
