import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const FAKE_NODE = join(import.meta.dir, 'fake-lares-node.ts');
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function waitFor<T>(fn: () => T | undefined | false | Promise<T | undefined | false>, ms = 5000, what = 'condition'): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
    await sleep(25);
  }
}

/** Temp sandbox: fake node wrapper (local binary + dist), fake ssh / ssh-keyscan on PATH, isolated fleet dir. */
export function makeFleetSandbox() {
  const root = mkdtempSync(join(tmpdir(), 'fleet-test-'));
  const bin = join(root, 'bin'); const dist = join(root, 'dist'); const home = join(root, 'remote-home'); const fleet = join(root, 'fleet');
  for (const d of [bin, dist, home, fleet]) mkdirSync(d, { recursive: true });
  const wrapper = `#!/bin/sh\nFAKE_VERSION_FILE=${join(root, 'node-version')} FAKE_MACHINE_ID_FILE=${join(root, 'machine-id')} exec bun run ${FAKE_NODE} "$@"\n`;
  writeFileSync(join(root, 'node-version'), '0.1.0');
  const nodeBin = join(bin, 'lares-node-local');
  const put = (p: string, body: string) => { writeFileSync(p, body); chmodSync(p, 0o755); };
  put(nodeBin, wrapper);
  for (const os of ['linux', 'darwin']) {
    for (const a of ['amd64', 'arm64']) put(join(dist, `lares-node-${os}-${a}`), wrapper);
  }
  put(join(bin, 'ssh'), `#!/bin/sh
if [ "$1" = "-G" ]; then printf 'hostname fakehost\\nport 22\\n'; exit 0; fi
while [ $# -gt 0 ]; do case "$1" in --) shift; break;; -o) shift 2;; *) shift;; esac; done
shift
if [ -f "${root}/ssh-down" ]; then echo "ssh: connect failed" >&2; exit 255; fi
if [ "$*" = "uname -sm" ]; then echo "Linux x86_64"; exit 0; fi
export HOME="${home}"
exec sh -c "$*"
`);
  Bun.spawnSync(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', join(root, 'hostkey')]);
  const pub = (require('node:fs').readFileSync(join(root, 'hostkey.pub'), 'utf8') as string).trim().split(' ').slice(0, 2).join(' ');
  put(join(bin, 'ssh-keyscan'), `#!/bin/sh\necho "# fakehost:22 SSH-2.0-fake"\necho "[fakehost]:22 ${pub}"\nif [ "$FAKE_KEYSCAN_FLIP" = "1" ]; then echo "[fakehost]:22 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UfKCtBUxdQjd3fdZRjFS+Jv0VLfM"; fi\n`);
  const env = {
    PATH: `${bin}:${process.env.PATH}`, LARES_NODE_BIN: nodeBin, LARES_SSH_BIN: join(bin, 'ssh'), LARES_SSH_KEYSCAN_BIN: join(bin, 'ssh-keyscan'), LARES_NODE_DIST: dist, LARES_FLEET_DIR: fleet, LARES_NODE_VERSION: '0.1.0',
    LARES_FLEET_BACKOFF_MS: '40,320', LARES_FLEET_POLL_MS: '600000',
  } as Record<string, string>;
  const saved: Record<string, string | undefined> = {};
  return {
    root, home, fleet, nodeBin,
    setNodeVersion(v: string) { writeFileSync(join(root, 'node-version'), v); },
    /** Every node spawned afterwards reports this machine_id (same host registered twice). */
    setMachineId(id: string) { writeFileSync(join(root, 'machine-id'), id); },
    setSshDown(down: boolean) { if (down) writeFileSync(join(root, 'ssh-down'), '1'); else require('node:fs').rmSync(join(root, 'ssh-down'), { force: true }); },
    apply() { for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; process.env[k] = v; } },
    restore() { for (const k of Object.keys(env)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } },
  };
}
