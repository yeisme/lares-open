import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { keyscanBin, NodeError, sshBaseArgs, sshBin, sshTargetProblem } from './node-link.js';

export type ExecResult = { code: number; stdout: string; stderr: string };
export type Exec = (argv: string[], opts?: { stdin?: string | Blob; timeoutMs?: number }) => Promise<ExecResult>;

/** argv-only process runner (no shell). */
export const defaultExec: Exec = async (argv, opts = {}) => {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(argv, { stdin: opts.stdin === undefined ? 'ignore' : typeof opts.stdin === 'string' ? new Blob([opts.stdin]) : opts.stdin, stdout: 'pipe', stderr: 'pipe' });
  } catch (err) { return { code: 127, stdout: '', stderr: err instanceof Error ? err.message : String(err) }; }
  const timer = setTimeout(() => { try { proc.kill(); } catch { /* */ } }, opts.timeoutMs ?? 30_000);
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout as ReadableStream).text(), new Response(proc.stderr as ReadableStream).text(), proc.exited]);
  clearTimeout(timer);
  return { code, stdout, stderr };
};

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');
export const nodeDistDir = (): string => process.env.LARES_NODE_DIST?.trim() || join(REPO_ROOT, 'node', 'dist');
export const nodeVersion = (): string | undefined => {
  const env = process.env.LARES_NODE_VERSION?.trim();
  if (env) return env;
  try { return readFileSync(join(nodeDistDir(), 'VERSION'), 'utf8').trim() || undefined; } catch { return undefined; }
};
export function localNodeBinary(): string | undefined {
  const env = process.env.LARES_NODE_BIN?.trim();
  if (env) return existsSync(env) ? env : undefined;
  const os = process.platform === 'win32' ? 'windows' : process.platform;
  const arch = process.arch === 'x64' ? 'amd64' : process.arch;
  const cand = join(nodeDistDir(), `lares-node-${os}-${arch}`);
  return existsSync(cand) ? cand : undefined;
}
export function fleetDir(): string {
  return process.env.LARES_FLEET_DIR?.trim() || join(process.env.PA_DATA_DIR?.trim() || join(homedir(), '.local', 'share', 'personal-assistant'), 'fleet');
}

/** The `.sha256` sidecar build.sh writes next to each dist binary (sha256sum format); undefined when absent. */
export function distSidecarDigest(os: string, arch: string): string | undefined {
  try { return readFileSync(join(nodeDistDir(), `lares-node-${os}-${arch}.sha256`), 'utf8').trim().split(/\s+/)[0]?.toLowerCase() || undefined; } catch { return undefined; }
}
const pinFile = (dir: string) => join(dir, 'node-digests.json');
function readPins(dir: string): Record<string, string> {
  try { const v = JSON.parse(readFileSync(pinFile(dir), 'utf8')); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

export type ProbeResult = { host_key_fingerprint: string; host_key_type: string; known_hosts_line: string };
export type InstallStep = 'upload' | 'verify' | 'start';
const KEY_PREFERENCE = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-rsa'];
export const REMOTE_BIN_DIR = '.local/share/lares-node/bin';

export class SshManager {
  constructor(readonly dir: string = fleetDir(), private readonly exec: Exec = defaultExec) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try { chmodSync(this.dir, 0o700); } catch { /* best effort: mode is ignored when the dir already exists */ }
  }

  private ssh(target: string, ...remote: string[]): string[] { return [sshBin(), ...sshBaseArgs(this.dir), '--', target, ...remote]; }

  /** `ssh -G` resolves ssh-config aliases to HostName/Port without connecting. */
  private async resolve(target: string): Promise<{ host: string; port: string }> {
    const fallbackHost = target.includes('@') ? target.slice(target.lastIndexOf('@') + 1) : target;
    const r = await this.exec([sshBin(), '-G', '--', target], { timeoutMs: 5000 });
    const map = new Map<string, string>();
    if (r.code === 0) for (const l of r.stdout.split('\n')) { const i = l.indexOf(' '); if (i > 0 && !map.has(l.slice(0, i))) map.set(l.slice(0, i), l.slice(i + 1).trim()); }
    return { host: map.get('hostname') || fallbackHost, port: map.get('port') || '22' };
  }

  /** Fingerprint only: ssh-keyscan, never logs in. */
  async probe(target: string): Promise<ProbeResult> {
    const problem = sshTargetProblem(target);
    if (problem) throw new NodeError('invalid_argument', problem);
    const { host, port } = await this.resolve(target);
    const scan = await this.exec([keyscanBin(), '-T', '5', '-p', port, '-t', 'ed25519,ecdsa,rsa', host], { timeoutMs: 15_000 });
    const lines = scan.stdout.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    const rank = (l: string) => { const i = KEY_PREFERENCE.indexOf(l.split(/\s+/)[1] ?? ''); return i < 0 ? 99 : i; };
    const line = lines.sort((a, b) => rank(a) - rank(b))[0];
    if (!line) throw new NodeError('host_unreachable', `ssh-keyscan returned no host key for ${host}:${port}.`);
    const kg = await this.exec(['ssh-keygen', '-lf', '-'], { stdin: `${line}\n`, timeoutMs: 5000 });
    const fp = kg.stdout.match(/(SHA256:[A-Za-z0-9+/=]+)/)?.[1];
    if (!fp) throw new NodeError('probe_failed', 'ssh-keygen could not fingerprint the host key.');
    return { host_key_fingerprint: fp, host_key_type: line.split(/\s+/)[1] ?? 'unknown', known_hosts_line: line };
  }

  /** Drops every trusted key for this host (on machine removal), so re-adding it needs a fresh fingerprint confirmation. */
  untrust(host: string): void {
    const file = join(this.dir, 'known_hosts');
    if (!host || !existsSync(file)) return;
    const kept = readFileSync(file, 'utf8').split('\n').filter((l) => l && l.split(/\s+/)[0] !== host);
    writeFileSync(file, kept.length ? `${kept.join('\n')}\n` : '', { mode: 0o600 });
  }

  /** Writes the exact (user-confirmed) keyscan line into the Lares-owned known_hosts. */
  trust(line: string): void {
    const file = join(this.dir, 'known_hosts');
    const existing = existsSync(file) ? readFileSync(file, 'utf8').split('\n') : [];
    if (!existing.includes(line)) appendFileSync(file, `${line}\n`, { mode: 0o600 });
    try { chmodSync(file, 0o600); } catch { /* best effort */ }
  }

  /** Uploads the right lares-node binary, verifies sha256, atomically renames; returns the remote path (with ~). */
  /**
   * The local dist binary must match its `.sha256` sidecar (`requirePinned` makes the sidecar mandatory — automatic
   * updates use it), and the first digest installed for a version/platform is pinned: a different binary under the
   * same VERSION is refused (`digest_changed`). After the rename, older remote binaries are pruned (current + one kept).
   */
  async install(target: string, onStep: (s: InstallStep, message?: string) => void, opts: { requirePinned?: boolean } = {}): Promise<{ remoteBin: string; version: string }> {
    const un = await this.exec(this.ssh(target, 'uname', '-sm'), { timeoutMs: 20_000 });
    if (un.code !== 0) throw new NodeError('ssh_failed', `ssh uname failed: ${un.stderr.trim().slice(-200) || `exit ${un.code}`}`);
    const [sys = '', mach = ''] = un.stdout.trim().split(/\s+/);
    const os = sys.toLowerCase() === 'linux' ? 'linux' : sys.toLowerCase() === 'darwin' ? 'darwin' : undefined;
    const arch = /^(x86_64|amd64)$/.test(mach) ? 'amd64' : /^(aarch64|arm64)$/.test(mach) ? 'arm64' : undefined;
    if (!os || !arch) throw new NodeError('unsupported', `unsupported remote platform: ${un.stdout.trim()}`);
    const src = join(nodeDistDir(), `lares-node-${os}-${arch}`);
    if (!existsSync(src)) throw new NodeError('node_binary_missing', `node binary not found: ${src}`);
    const bytes = new Uint8Array(await Bun.file(src).arrayBuffer());
    const sha = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
    const version = nodeVersion() ?? `dev-${sha.slice(0, 8)}`;
    if (!/^[A-Za-z0-9._-]+$/.test(version)) throw new NodeError('invalid_argument', 'node version contains unsafe characters.');
    const sidecar = distSidecarDigest(os, arch);
    if (sidecar && sidecar !== sha) throw new NodeError('checksum_mismatch', `local lares-node-${os}-${arch} does not match its .sha256 sidecar.`);
    if (!sidecar && opts.requirePinned) throw new NodeError('digest_unpinned', `lares-node-${os}-${arch} has no .sha256 sidecar; automatic updates need one (run node/build.sh).`);
    const pinKey = `${version}/${os}-${arch}`;
    const pins = readPins(this.dir);
    if (pins[pinKey] && pins[pinKey] !== sha) throw new NodeError('digest_changed', `lares-node ${version} (${os}-${arch}) changed since it was first installed; bump VERSION to ship a new binary.`);
    const rel = `${REMOTE_BIN_DIR}/lares-node-${version}`;
    onStep('upload', `uploading ${bytes.length} bytes`);
    const up = await this.exec(this.ssh(target, `mkdir -p ~/${REMOTE_BIN_DIR} && cat > ~/${rel}.tmp`), { stdin: new Blob([bytes]), timeoutMs: 300_000 });
    if (up.code !== 0) throw new NodeError('upload_failed', `upload failed: ${up.stderr.trim().slice(-200) || `exit ${up.code}`}`);
    onStep('verify');
    const sum = await this.exec(this.ssh(target, `sha256sum ~/${rel}.tmp 2>/dev/null || shasum -a 256 ~/${rel}.tmp`), { timeoutMs: 30_000 });
    if (sum.code !== 0 || sum.stdout.trim().split(/\s+/)[0] !== sha) {
      await this.exec(this.ssh(target, `rm -f ~/${rel}.tmp`)).catch(() => undefined);
      throw new NodeError('checksum_mismatch', 'remote sha256 does not match the uploaded binary.');
    }
    const mv = await this.exec(this.ssh(target, `chmod 755 ~/${rel}.tmp && mv -f ~/${rel}.tmp ~/${rel}`), { timeoutMs: 20_000 });
    if (mv.code !== 0) throw new NodeError('install_failed', `chmod/mv failed: ${mv.stderr.trim().slice(-200)}`);
    if (!pins[pinKey]) { pins[pinKey] = sha; writeFileSync(pinFile(this.dir), `${JSON.stringify(pins, null, 2)}\n`, { mode: 0o600 }); }
    // best effort: keep the current binary and the newest previous one (rollback), drop the rest
    await this.exec(this.ssh(target, `cd ~/${REMOTE_BIN_DIR} && ls -1t lares-node-* 2>/dev/null | grep -v '\\.tmp$' | grep -v -x 'lares-node-${version}' | tail -n +2 | xargs -r rm -f --`), { timeoutMs: 20_000 }).catch(() => undefined);
    onStep('start');
    return { remoteBin: `~/${rel}`, version };
  }
}
