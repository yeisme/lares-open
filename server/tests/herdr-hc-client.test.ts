import { describe, expect, test } from 'bun:test';
import { createServer, type Server, type Socket } from 'node:net';
import { FakeHerdrCoreClient, HcHerdrCoreClient, HerdrCoreRuntime } from '../src/runtime/herdr-core.js';

const listen = (server: Server, path: string) =>
  new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      server.off('error', reject);
      resolve();
    });
  });

const close = (server: Server) =>
  new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));

const sendRpc = (socket: Socket, id: number, result: Record<string, unknown> = {}) => {
  socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
};

describe('HcHerdrCoreClient', () => {
  test('maps terminal operations to hc JSON-RPC and preserves request ids', async () => {
    const socketPath = `/tmp/lares-herdr-hc-${process.pid}-${Date.now()}.sock`;
    const requests: { id: number; method: string; params: Record<string, unknown> }[] = [];
    const server = createServer((socket) => {
      let buffer = '';
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        for (;;) {
          const newline = buffer.indexOf('\n');
          if (newline < 0) break;
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          const request = JSON.parse(line) as { id: number; method: string; params: Record<string, unknown> };
          requests.push(request);
          switch (request.method) {
            case 'terminal.list':
              sendRpc(socket, request.id, {
                terminals: [
                  {
                    address: 'term_existing',
                    name: 'existing',
                    cwd: '/tmp/existing',
                    status: { state: 'idle' },
                    turn: 4,
                    labels: { pa_thread: 'thread_1' },
                  },
                ],
              });
              break;
            case 'terminal.run':
              sendRpc(socket, request.id, {
                address: 'term_spawned',
                name: request.params.name,
                cwd: request.params.cwd,
                status: { state: 'working' },
                turn: 1,
                labels: request.params.labels,
              });
              break;
            case 'terminal.send':
              // A response with another id must not settle this request.
              if (request.params.text === 'next') sendRpc(socket, request.id + 100, { turn: 99 });
              sendRpc(socket, request.id, { turn: 5 });
              break;
            case 'terminal.label':
              sendRpc(socket, request.id, {
                address: request.params.terminal,
                status: { state: 'working' },
                labels: { settled: '1000:5' },
              });
              break;
            case 'terminal.kill':
              sendRpc(socket, request.id, { address: request.params.terminal, status: { state: 'idle' } });
              break;
            case 'terminal.wait':
              sendRpc(socket, request.id, {
                address: request.params.terminal,
                status: { state: 'done' },
                turn: 5,
              });
              break;
            default:
              sendRpc(socket, request.id);
          }
        }
      });
    });

    await listen(server, socketPath);
    const client = new HcHerdrCoreClient({ socketPath, timeoutMs: 500, refreshMs: 60_000 });
    try {
      await client.refresh();
      expect(client.isConnected()).toBe(true);
      expect(client.listTerminals().map((terminal) => terminal.terminal_id)).toContain('term_existing');

      const spawned = await client.spawnTerminal({
        name: 'run_1',
        template_name: 'pa-lead',
        task_brief: 'brief',
        cwd: '/tmp/run',
        labels: { pa_thread: 'thread_2' },
      });
      expect(spawned).toMatchObject({ ok: true, terminal: { terminal_id: 'term_spawned' } });

      const sent = await client.sendToTerminal('term_spawned', 'next', { force: true, onlyIf: 'working' });
      expect(sent).toEqual({ ok: true, turn_seq: 5, detail: 'Delivered to term_spawned (hc turn 5).' });
      expect(requests.find((request) => request.method === 'terminal.send' && request.params.text === 'next')?.params).toMatchObject({
        terminal: 'term_spawned',
        text: 'next',
        force: true,
        if: 'working',
      });

      const labeled = await client.setLabels('term_spawned', { settled: '1000:5' });
      expect(labeled).toEqual({ ok: true, labels: { 'pa.template': 'pa-lead', pa_thread: 'thread_2', settled: '1000:5' } });
      expect((requests.find((request) => request.method === 'terminal.label')?.params.labels as Record<string, string>)).toEqual({
        settled: '1000:5',
      });

      expect(await client.interruptTerminal('term_spawned')).toEqual({ ok: true, status: 'stopped' });
      const waited = await client.waitTerminal('term_spawned', 'children_all');
      expect(waited).toMatchObject({ terminal_id: 'term_spawned', settled: true, osc_state: 'done', turn_seq: 5 });

      const ids = requests.map((request) => request.id);
      expect(ids.every((id) => Number.isInteger(id))).toBe(true);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual(ids.map((_, index) => index + 1));
    } finally {
      client.dispose();
      await close(server);
    }
  });

  test('transparently includes data.kind in RPC errors and degrades when socket is absent', async () => {
    const socketPath = `/tmp/lares-herdr-hc-error-${process.pid}-${Date.now()}.sock`;
    const server = createServer((socket) => {
      socket.once('data', (chunk) => {
        const request = JSON.parse(chunk.toString('utf8')) as { id: number };
        socket.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: request.id,
            error: { code: -32000, message: 'cannot send', data: { kind: 'terminal_busy' } },
          })}\n`,
        );
      });
    });
    await listen(server, socketPath);
    const client = new HcHerdrCoreClient({ socketPath, timeoutMs: 100, refreshMs: 60_000 });
    try {
      const error = await client.sendToTerminal('term_1', 'blocked');
      expect(error.ok).toBe(false);
      expect(error.detail).toContain('cannot send (terminal_busy)');
    } finally {
      client.dispose();
      await close(server);
    }

    const missing = new HcHerdrCoreClient({ socketPath: `${socketPath}.missing`, timeoutMs: 100, refreshMs: 60_000 });
    try {
      await missing.refresh();
      expect(missing.isConnected()).toBe(false);
      const spawned = await missing.spawnTerminal({ template_name: 'pa-lead', task_brief: 'x' });
      expect(spawned).toMatchObject({ ok: false, reason: 'observability_disconnected' });
    } finally {
      missing.dispose();
    }
  });

  test('explicit PA_RUNTIME_HERDR=false disables the runtime while default remains enabled', () => {
    const previous = process.env.PA_RUNTIME_HERDR;
    try {
      process.env.PA_RUNTIME_HERDR = 'false';
      expect(new HerdrCoreRuntime(undefined, undefined).probe().state).toBe('disabled');
      process.env.PA_RUNTIME_HERDR = 'true';
      const enabledClient = new FakeHerdrCoreClient();
      enabledClient.connected = false;
      expect(new HerdrCoreRuntime(enabledClient, undefined).probe().state).toBe('error');
    } finally {
      if (previous === undefined) delete process.env.PA_RUNTIME_HERDR;
      else process.env.PA_RUNTIME_HERDR = previous;
    }
  });
});
