/**
 * Normalize host paths before run-event metadata is validated or persisted.
 * Event metadata may identify a file, but must never retain the host's path.
 */
const PATH_PLACEHOLDER = '$WT';

function basename(path: string): string {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts.at(-1) || '…';
}

function replacement(path: string): string {
  return `${PATH_PLACEHOLDER}/${basename(path)}`;
}

/**
 * Legitimate URLs are masked while path tokens are rewritten so a
 * scheme-relative `host//path` is never mistaken for a UNC share. Only
 * `file:` is exempt: it names a local path and is normalized like one.
 */
const URL_SCHEME = /(?<![A-Za-z0-9+.-])((?:https?|ftp|wss?|ssh|git|s3|gs|oss):\/\/[^\s"'<>]*)/gi;

/** A path token, including UNC (`\\srv\share` / `//srv/share`) and home/drive forms. */
const PATH_TOKEN = /(^|[\s"'=:(,;])((?:~[\\/]|[A-Za-z]:[\\/]|\\\\|\/\/|\/)[^\s"'=:(,;]*?)(?=[\s"'=():;,!?]|$)/g;

/**
 * A quoted path may contain spaces, so the token rule above would stop at the
 * first space and leave the remaining segments behind. Whole quoted values are
 * replaced before token rewriting to avoid that partial disclosure.
 */
const QUOTED_PATH = /(["'])((?:~[\\/]|[A-Za-z]:[\\/]|\\\\|\/\/|\/)[^"']*)\1/g;

/** Whole-value forms: a field that is exactly one path. */
const PURE_PATH = /^(?:~[\\/]|[A-Za-z]:[\\/]|\\\\|\/\/|\/)/;

/**
 * Replace POSIX, home-relative, Windows drive, UNC (including embedded and
 * `file:` URL spellings) paths while leaving absolute URLs intact.
 * The returned value is safe to store as event metadata.
 */
export function normalizeEventPath(value: string): string {
  if (!value) return value;
  // `file:///home/u/x` and `file://srv/share/x` name local paths, not URLs.
  if (/^file:\/\//i.test(value)) return replacement(value.replace(/^file:\/\//i, ''));
  // cwd is normally the complete value. Handling a path with spaces here also
  // prevents a filename tail from escaping through the token boundary below.
  if (PURE_PATH.test(value)) return replacement(value);
  // Mask URLs first: their `//` is not a share separator.
  const masked: string[] = [];
  const work = value.replace(URL_SCHEME, (match) => {
    masked.push(match);
    return `\u0000${masked.length - 1}\u0000`;
  });
  const rewritten = work
    .replace(QUOTED_PATH, (_match, quote: string, path: string) => `${quote}${replacement(path)}${quote}`)
    .replace(PATH_TOKEN, (_match, lead: string, path: string) => `${lead}${replacement(path)}`);
  return rewritten.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => masked[Number(index)]!);
}

export function normalizeRunEventPaths<
  T extends {
    cwd?: string;
    target?: string;
    gap?: { reason: string; from: string; to?: string };
  },
>(event: T): T {
  if (event.cwd !== undefined) event.cwd = normalizeEventPath(event.cwd);
  if (event.target !== undefined) event.target = normalizeEventPath(event.target);
  // `gap` explains a disconnect in free text but can quote the paths involved.
  if (event.gap) {
    event.gap.reason = normalizeEventPath(event.gap.reason);
    event.gap.from = normalizeEventPath(event.gap.from);
    if (event.gap.to !== undefined) event.gap.to = normalizeEventPath(event.gap.to);
  }
  return event;
}
