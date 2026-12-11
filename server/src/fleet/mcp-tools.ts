import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { fleetEnabled, fleetFor } from './service.js';

export const FLEET_MCP_TOOLS = [
  {
    name: 'lares_fleet_list',
    description: 'List Lares Fleet machines and agent threads (status running / needs_you / reported ...). Optional filters: machine_ref, bot_ref.',
    inputSchema: { type: 'object', properties: { machine_ref: { type: 'string' }, bot_ref: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'lares_fleet_dispatch',
    description: 'Start an agent thread on a fleet machine (machine_ref "auto" picks the best placement). Audited as dispatched_by=bot; bot_ref is recorded as claimed by the caller. Refused while the runtime kill switch or device lock is on, or when LARES_FLEET_BOT_DISPATCH=off.',
    inputSchema: {
      type: 'object', required: ['cwd', 'runtime', 'prompt'],
      properties: {
        machine_ref: { type: 'string' }, cwd: { type: 'string' }, runtime: { type: 'string' }, prompt: { type: 'string' }, title: { type: 'string' }, bot_ref: { type: 'string' },
        idempotency_key: { type: 'string', description: 'Reuse on retry of the same intent.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lares_fleet_read',
    description: 'Read the recent terminal text (default 200 lines) of a fleet thread dispatched by a bot (user and hand-started threads are not readable here).',
    inputSchema: { type: 'object', required: ['thread_ref'], properties: { thread_ref: { type: 'string' }, lines: { type: 'number' } }, additionalProperties: false },
  },
  {
    name: 'lares_fleet_wait',
    description: 'Wait until a fleet thread leaves running (needs_you / reported / idle / stopped ...) or timeout_s (max 120) elapses.',
    inputSchema: { type: 'object', required: ['thread_ref'], properties: { thread_ref: { type: 'string' }, timeout_s: { type: 'number' } }, additionalProperties: false },
  },
  {
    name: 'lares_fleet_ports',
    description: 'Discover listening TCP ports on a fleet machine.',
    inputSchema: { type: 'object', required: ['machine_ref'], properties: { machine_ref: { type: 'string' }, include_system: { type: 'boolean' } }, additionalProperties: false },
  },
  {
    name: 'lares_fleet_forward_open',
    description: 'Create and start a loopback port forward on a fleet machine.',
    inputSchema: {
      type: 'object',
      required: ['machine_ref', 'remote_port'],
      properties: {
        machine_ref: { type: 'string' },
        remote_port: { type: 'number' },
        remote_host: { type: 'string' },
        label: { type: 'string' },
        protocol: { type: 'string', enum: ['http', 'ws', 'tcp'] },
        exposure: { type: 'string', enum: ['preview_origin', 'path_proxy', 'desktop_local'] },
        thread_ref: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lares_fleet_forward_close',
    description: 'Stop or delete an existing fleet port forward.',
    inputSchema: {
      type: 'object',
      required: ['forward_ref'],
      properties: { forward_ref: { type: 'string' }, remove: { type: 'boolean' } },
      additionalProperties: false,
    },
  },
  {
    name: 'lares_fleet_fs_list',
    description: 'List files in a remote machine directory under an allowed workspace root.',
    inputSchema: {
      type: 'object',
      required: ['machine_ref', 'root'],
      properties: { machine_ref: { type: 'string' }, root: { type: 'string' }, path: { type: 'string' }, show_hidden: { type: 'boolean' } },
      additionalProperties: false,
    },
  },
  {
    name: 'lares_fleet_fs_read',
    description: 'Read a bounded read-only slice of a non-sensitive workspace file on a fleet machine.',
    inputSchema: {
      type: 'object',
      required: ['machine_ref', 'root', 'path'],
      properties: { machine_ref: { type: 'string' }, root: { type: 'string' }, path: { type: 'string' }, offset_bytes: { type: 'number' } },
      additionalProperties: false,
    },
  },
] as const;

export const isFleetTool = (name: string): boolean => FLEET_MCP_TOOLS.some((t) => t.name === name);

const s = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** Bots may only look into threads that bots started; user terminals can hold secrets typed by hand. */
function botThread(control: ControlPlane, owner: string, ref: string) {
  const t = fleetFor(control).thread(owner, ref);
  if (t.dispatched_by !== 'bot') throw new ControlPlaneApiError(403, 'thread_not_bot_owned', 'Bots can only read or wait on threads dispatched by a bot.');
  return t;
}

export async function callFleetTool(control: ControlPlane, owner: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  if (!fleetEnabled()) throw new ControlPlaneApiError(404, 'feature_disabled', 'Lares Fleet is disabled.');
  const hub = fleetFor(control);
  switch (name) {
    case 'lares_fleet_list':
      return { machines: hub.machines(owner), threads: hub.threadList(owner, { machine: s(args.machine_ref), bot: s(args.bot_ref) }) };
    case 'lares_fleet_dispatch': {
      if (process.env.LARES_FLEET_BOT_DISPATCH === 'off') throw new ControlPlaneApiError(403, 'bot_dispatch_disabled', 'Bot fleet dispatch is disabled (LARES_FLEET_BOT_DISPATCH=off).');
      const input = { machine_ref: s(args.machine_ref) ?? 'auto', cwd: s(args.cwd), runtime: s(args.runtime), prompt: s(args.prompt), title: s(args.title), bot_ref: s(args.bot_ref) };
      if (!input.cwd || !input.runtime || !input.prompt) throw new ControlPlaneApiError(400, 'invalid_argument', 'cwd, runtime and prompt are required.');
      if (!/^[A-Za-z0-9._-]{1,40}$/.test(input.runtime)) throw new ControlPlaneApiError(400, 'invalid_argument', 'runtime is invalid.');
      const key = s(args.idempotency_key);
      const scope = key ? `${owner}:fleet:mcp.dispatch:${key}` : undefined;
      if (scope) {
        const prior = control.store.mutationIdempotency.get(scope);
        if (prior) {
          if (prior.digest !== JSON.stringify(input)) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'idempotency_key was already used with a different dispatch.');
          return { replayed: true, ...(prior.result as object) };
        }
      }
      const r = await hub.dispatch(owner, input as Parameters<typeof hub.dispatch>[1], 'bot', key);
      if (scope) control.store.mutationIdempotency.set(scope, { digest: JSON.stringify(input), result: r });
      return r;
    }
    case 'lares_fleet_read': {
      const ref = s(args.thread_ref);
      if (!ref) throw new ControlPlaneApiError(400, 'invalid_argument', 'thread_ref is required.');
      botThread(control, owner, ref);
      const lines = Math.min(Math.max(Number(args.lines ?? 200) || 200, 1), 2000);
      return { text: await hub.read(owner, ref, lines) };
    }
    case 'lares_fleet_wait': {
      const ref = s(args.thread_ref);
      if (!ref) throw new ControlPlaneApiError(400, 'invalid_argument', 'thread_ref is required.');
      const deadline = Date.now() + Math.min(Math.max(Number(args.timeout_s ?? 60) || 60, 1), 120) * 1000;
      let t = botThread(control, owner, ref);
      while (t.status === 'running' && Date.now() < deadline) { await Bun.sleep(500); t = hub.thread(owner, ref); }
      return { thread: t, timed_out: t.status === 'running' };
    }
    case 'lares_fleet_ports': {
      const mref = s(args.machine_ref);
      if (!mref) throw new ControlPlaneApiError(400, 'invalid_argument', 'machine_ref is required.');
      return { ports: await hub.portsList(owner, mref, args.include_system === true) };
    }
    case 'lares_fleet_forward_open': {
      const mref = s(args.machine_ref);
      const port = Number(args.remote_port);
      if (!mref || !Number.isInteger(port)) throw new ControlPlaneApiError(400, 'invalid_argument', 'machine_ref and remote_port are required.');
      const proto = args.protocol === 'ws' || args.protocol === 'tcp' ? args.protocol : 'http';
      const exp = args.exposure === 'path_proxy' || args.exposure === 'desktop_local' ? args.exposure : 'preview_origin';
      return { forward: hub.createForward(owner, { machine_ref: mref, remote_port: port, remote_host: s(args.remote_host), label: s(args.label), protocol: proto, exposure: exp, thread_ref: s(args.thread_ref) }) };
    }
    case 'lares_fleet_forward_close': {
      const fref = s(args.forward_ref);
      if (!fref) throw new ControlPlaneApiError(400, 'invalid_argument', 'forward_ref is required.');
      if (args.remove === true) {
        hub.removeForward(owner, fref);
        return { removed: true, forward_ref: fref };
      }
      return { forward: hub.stopForward(owner, fref) };
    }
    case 'lares_fleet_fs_list': {
      const mref = s(args.machine_ref);
      const root = s(args.root);
      if (!mref || !root) throw new ControlPlaneApiError(400, 'invalid_argument', 'machine_ref and root are required.');
      return await hub.fsList(owner, mref, { root, path: s(args.path) ?? '', show_hidden: args.show_hidden === true });
    }
    case 'lares_fleet_fs_read': {
      const mref = s(args.machine_ref);
      const root = s(args.root);
      const fpath = s(args.path);
      if (!mref || !root || !fpath) throw new ControlPlaneApiError(400, 'invalid_argument', 'machine_ref, root and path are required.');
      return { file: await hub.fsRead(owner, mref, { root, path: fpath, offset_bytes: typeof args.offset_bytes === 'number' ? args.offset_bytes : 0 }) };
    }
  }
  throw new ControlPlaneApiError(404, 'not_found', `Unknown fleet tool ${name}.`);
}
