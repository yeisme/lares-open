// Fake lares-node speaking lares.node.v1 NDJSON on stdio. Test-only control methods: test.emit, test.exit, test.calls, test.set.
import { connect, type Socket } from 'node:net';

const send = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`);
const calls: { method: string; params: any }[] = [];
const agents = new Map<string, any>();
const tunnels = new Map<string, Socket>();
let seq = 0;
const knobs: Record<string, any> = {};
const now = () => new Date().toISOString();

const fakeFiles: Record<string, string> = {
  'README.md': '# Lares Fake Repo\n\nhello workspace\n',
  'src/app.ts': 'export const greet = (name: string) => `hi ${name}`;\n',
};

send({ t: 'evt', event: 'hello', data: {
  protocol: process.env.FAKE_NODE_PROTOCOL ?? 'lares.node.v1', node_version: (() => { try { return require('node:fs').readFileSync(process.env.FAKE_VERSION_FILE!, 'utf8').trim(); } catch { return '0.2.0'; } })(), machine_id: (() => { try { return require('node:fs').readFileSync(process.env.FAKE_MACHINE_ID_FILE!, 'utf8').trim(); } catch { return `fake-${process.pid}`; } })(), hostname: 'fakehost', os: 'linux', arch: 'amd64',
  kind_hint: 'server', executor: 'herdr', herdr: { available: true, version: '0.9.5' },
  runtimes: [{ kind: 'claude', path: '/usr/bin/claude' }, { kind: 'codex', path: '/usr/bin/codex' }],
  capabilities: ['telemetry', 'agents', 'fs.read', 'ports.discover', 'tunnel', 'git.diff'],
} });
send({ t: 'evt', event: 'sample', data: { at: now(), cpu_pct: 12, mem_pct: 30, load1: 0.5, ncpu: 8, uptime_s: 100 } });

const handlers: Record<string, (p: any) => any> = {
  ping: () => ({ now: now() }),
  'telemetry.sample': () => ({ at: now(), cpu_pct: knobs.cpu ?? 12, mem_pct: 30, load1: 0.5, ncpu: 8, uptime_s: 100 }),
  'agents.list': () => ({ agents: [...agents.values()], observability: knobs.observability ?? 'connected' }),
  'agents.start': (p) => {
    const a = { terminal_id: `t${++seq}`, agent: p.runtime, status: 'working', cwd: p.cwd, name: p.name, title: String(p.prompt ?? '').slice(0, 40), updated_at: now() };
    agents.set(a.terminal_id, a);
    return { agent: a };
  },
  'agents.prompt': () => ({ delivered: true }),
  'agents.stop': (p) => { agents.delete(p.terminal_id); return { stopped: true }; },
  'agents.read': (p) => ({ text: Array.from({ length: p.lines ?? 5 }, (_, i) => `line ${i + 1}`).join('\n') }),
  'terminal.attach': (p) => { setTimeout(() => send({ t: 'evt', event: 'terminal.frame', data: { stream_id: 's1', terminal_id: p.terminal_id, seq: 1, text: 'FRAME-1' } }), 30); return { stream_id: 's1' }; },
  'terminal.detach': () => ({}),
  'terminal.input': (p) => { send({ t: 'evt', event: 'terminal.frame', data: { stream_id: 's1', terminal_id: p.terminal_id, seq: 2, text: `ECHO:${p.text ?? (p.keys ?? []).join('+')}` } }); return {}; },
  'git.status': (p) => {
    if (String(p.cwd).startsWith('/nope') || String(p.cwd).startsWith('~/')) throw { code: 'not_found', message: 'no such repo' };
    return { branch: 'main', dirty: 2, ahead: 0, behind: 0, head: 'abc123', toplevel: p.cwd };
  },
  'git.diff': (p) => ({
    cwd: p.cwd,
    branch: 'main',
    staged: Boolean(p.staged),
    files: [{ path: 'src/app.ts', status: 'M', additions: 1, deletions: 0 }],
    patch: 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n+export const greet = (name: string) => `hi ${name}`;\n',
    truncated: false,
  }),
  'git.bundle': () => ({ bundle_b64: 'QUJD', patch: 'diff', base: 'abc123', branch: 'main' }),
  'git.apply': () => ({ applied: true }),
  'fs.roots': (p) => ({ roots: [{ root: p.thread_cwd ?? '/work/fake', label: 'fake', kind: 'repo', read_only: true }] }),
  'fs.list': (p) => ({
    root: p.root,
    path: p.path ?? '',
    entries: p.path === 'src'
      ? [{ name: 'app.ts', rel_path: 'src/app.ts', kind: 'file', size_bytes: 54, git_status: 'M' }]
      : [
          { name: 'src', rel_path: 'src', kind: 'dir' },
          { name: 'README.md', rel_path: 'README.md', kind: 'file', size_bytes: 34 },
        ],
    truncated: false,
  }),
  'fs.search': (p) => ({
    root: p.root,
    entries: Object.keys(fakeFiles).filter((k) => !p.query || k.toLowerCase().includes(String(p.query).toLowerCase())).map((k) => ({ name: k.split('/').pop(), rel_path: k, kind: 'file', size_bytes: fakeFiles[k]!.length })),
    truncated: false,
  }),
  'fs.read': (p) => {
    if (String(p.path).includes('.env') || String(p.path).includes('id_ed25519')) throw { code: 'sensitive_blocked', message: 'sensitive file blocked' };
    const text = fakeFiles[p.path];
    if (!text) throw { code: 'not_found', message: 'file not found' };
    return { root: p.root, rel_path: p.path, abs_path: `${p.root}/${p.path}`, encoding: 'utf8', binary: false, mime: 'text/plain', content: text, size_bytes: text.length, line_count: text.split('\n').length, truncated: false, sha256: 'fake' };
  },
  'ports.list': () => ({
    ports: Array.isArray(knobs.ports) ? knobs.ports : [{ port: 5173, bind_addr: '127.0.0.1', pid: 1001, process_name: 'vite', cwd: '/work/fake', protocol_hint: 'http' }],
  }),
  'tunnel.open': (p) => new Promise((resolve, reject) => {
    const sock = connect({ host: p.target_host || '127.0.0.1', port: Number(p.target_port) });
    sock.once('connect', () => {
      tunnels.set(p.channel_id, sock);
      sock.on('data', (chunk) => send({ t: 'evt', event: 'tunnel.data', data: { channel_id: p.channel_id, data_b64: chunk.toString('base64') } }));
      sock.on('close', () => {
        tunnels.delete(p.channel_id);
        send({ t: 'evt', event: 'tunnel.close', data: { channel_id: p.channel_id, reason: 'eof' } });
      });
      resolve({ opened: true });
    });
    sock.once('error', (err) => reject({ code: 'connection_refused', message: err.message }));
  }),
  'tunnel.data': (p) => {
    const sock = tunnels.get(p.channel_id);
    if (!sock) throw { code: 'not_found', message: 'channel not found' };
    sock.write(Buffer.from(String(p.data_b64 ?? ''), 'base64'));
    return {};
  },
  'tunnel.ack': () => ({}),
  'tunnel.close': (p) => {
    const sock = tunnels.get(p.channel_id);
    tunnels.delete(p.channel_id);
    sock?.destroy();
    return {};
  },
  'quota.read': () => ({ accounts: [{ provider: 'anthropic', account_label: 'acct', windows: [{ kind: 'burst_5h', used_pct: knobs.quota ?? 85, source: 'measured' }] }] }),
  'node.drain': () => { const busy = [...agents.values()].filter((a) => a.status === 'working').length; return { drained: busy === 0, busy_agents: busy }; },
  'test.emit': (p) => { send({ t: 'evt', event: p.event, data: p.data }); return {}; },
  'test.exit': () => { setTimeout(() => process.exit(3), 10); return {}; },
  'test.calls': () => ({ calls }),
  'test.set': (p) => { Object.assign(knobs, p); return {}; },
  'test.setagent': (p) => { agents.set(p.agent.terminal_id, p.agent); return {}; },
};

const rl = require('node:readline').createInterface({ input: process.stdin });
rl.on('line', (line: string) => {
  let f: any;
  try { f = JSON.parse(line); } catch { return; }
  if (f.t !== 'req') return;
  if (!f.method.startsWith('test.')) calls.push({ method: f.method, params: f.params });
  const h = handlers[f.method];
  if (!h) return send({ t: 'res', id: f.id, error: { code: 'unsupported', message: f.method } });
  Promise.resolve()
    .then(() => h(f.params ?? {}))
    .then((result) => send({ t: 'res', id: f.id, result }))
    .catch((e: any) => send({ t: 'res', id: f.id, error: { code: e?.code ?? 'internal', message: e?.message ?? String(e) } }));
});
rl.on('close', () => process.exit(0));
