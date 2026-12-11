import type { AcceptanceCommand } from './contract.js';

/**
 * Control-plane re-run of acceptance commands inside the lease worktree. argv only (no shell),
 * a scrubbed env (parent secrets never reach the command) and a hard timeout.
 */
const CHECK_ENV_KEYS = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TERM', 'BUN_INSTALL', 'GOPATH', 'GOCACHE', 'CARGO_HOME', 'RUSTUP_HOME'];
const MAX_CAPTURE_CHARS = 32_000;

export type CheckRun = { exit_code: number; duration_ms: number; stdout: string; stderr: string; timed_out: boolean };

export function checkEnv(source: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = { CI: '1', NO_COLOR: '1' };
  for (const k of CHECK_ENV_KEYS) if (source[k]) env[k] = source[k]!;
  return env;
}

export function checkTimeoutMs(): number {
  const n = Number(process.env.LARES_BRIEF_CHECK_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 30 * 60_000) : 120_000;
}

const clip = (s: string) => (s.length > MAX_CAPTURE_CHARS ? `${s.slice(0, MAX_CAPTURE_CHARS)}\n…[truncated]` : s);

export async function runCheck(cmd: AcceptanceCommand, cwd: string, timeoutMs = checkTimeoutMs()): Promise<CheckRun> {
  const started = Date.now();
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(cmd.argv, { cwd, env: checkEnv(), stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
  } catch (err) {
    // Executable not found: a measured failure, not an unknown.
    return { exit_code: 127, duration_ms: Date.now() - started, stdout: '', stderr: String((err as Error).message ?? err).slice(0, 500), timed_out: false };
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill('SIGTERM');
    setTimeout(() => proc.kill('SIGKILL'), 2_000).unref?.();
  }, timeoutMs);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout as ReadableStream).text(),
    new Response(proc.stderr as ReadableStream).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  return { exit_code: timedOut ? -1 : code, duration_ms: Date.now() - started, stdout: clip(stdout), stderr: clip(stderr), timed_out: timedOut };
}
