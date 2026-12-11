import { ControlPlaneApiError } from '../errors.js';
import { openDualModeAssistantDb, type AssistantDb } from '../db/client.js';
import { AuthStore } from './store.js';

/** Result of one `pa auth` subcommand, before envelope rendering. */
export type AuthCliResult = {
  summary: string;
  facts: Record<string, string | number | boolean>;
  rows?: { id: string; columns: string[] }[];
  data?: Record<string, unknown>;
  risks?: string[];
};

// The server keeps auth state in memory and loads it on start, so offline edits only reach it after a restart.
const RESTART_NOTE = 'Auth changes made here take effect when the server next starts; stop it first (PGlite refuses a second process).';

function requireOwner(store: AuthStore): string {
  const owner = store.ownerRef();
  if (!owner) throw new ControlPlaneApiError(409, 'not_bootstrapped', 'No owner yet. Open the web app and use first-time setup.', false, 'pa auth status');
  return owner;
}

/** Runs `pa auth <sub>` against an attached store. Exported for tests. */
export async function runAuthCommand(store: AuthStore, sub: string, arg?: string): Promise<AuthCliResult> {
  if (sub === 'status' || sub === 'list') {
    const owner = store.ownerRef();
    const devices = owner ? store.listDevices(owner, '') : [];
    return {
      summary: owner ? `Owner ${owner} with ${devices.length} signed-in device(s).` : 'No owner yet; first-time setup is still available.',
      facts: { bootstrapped: Boolean(owner), ...(owner ? { owner_ref: owner, devices: devices.length, live_pairing_codes: store.livePairingCodes(owner) } : {}) },
    };
  }
  if (sub === 'devices') {
    const owner = requireOwner(store);
    const devices = store.listDevices(owner, '');
    return {
      summary: `${devices.length} device(s) for ${owner}.`,
      facts: { owner_ref: owner, devices: devices.length },
      rows: devices.map((d) => ({ id: d.device_id, columns: [d.name, `last seen ${d.last_seen_at}`] })),
      data: { devices },
    };
  }
  if (sub === 'revoke') {
    const owner = requireOwner(store);
    if (!arg) throw new ControlPlaneApiError(400, 'missing_argument', 'pa auth revoke requires a device_id.', false, 'pa auth devices');
    if (!store.revoke(owner, arg)) throw new ControlPlaneApiError(404, 'not_found', `Device ${arg} not found.`, false, 'pa auth devices');
    await store.settle();
    return { summary: `Removed device ${arg}.`, facts: { owner_ref: owner, device_id: arg, revoked: true }, risks: [RESTART_NOTE] };
  }
  if (sub === 'pairing-code') {
    const owner = requireOwner(store);
    const made = store.createPairingCode(owner);
    if (!made) throw new ControlPlaneApiError(429, 'pairing_code_limit', 'At most 5 live pairing codes are allowed.', true, 'wait_for_expiry');
    await store.settle();
    return {
      summary: `Pairing code ${made.code} (single use, expires ${made.expires_at}). Enter it on the sign-in screen under 用配对码.`,
      facts: { owner_ref: owner, code: made.code, expires_at: made.expires_at },
      risks: [RESTART_NOTE],
    };
  }
  throw new ControlPlaneApiError(400, 'unknown_subcommand', `Unknown auth subcommand: ${sub}.`, false, 'pa auth status | devices | revoke <device_id> | pairing-code');
}

/** Opens the configured database (PA_PERSISTENCE / DATABASE_URL / PA_DATA_DIR), runs one command, and closes it. */
export async function runAuthCli(sub: string, arg?: string, open: () => Promise<{ db: AssistantDb; close: () => Promise<void> }> = openDualModeAssistantDb): Promise<AuthCliResult> {
  if (process.env.PA_PERSISTENCE === 'memory') {
    throw new ControlPlaneApiError(400, 'auth_store_unavailable', 'PA_PERSISTENCE=memory keeps auth only inside the running server.', false, 'Use the web app: 系统 → 设备与唤醒 → 登录设备');
  }
  let handle: { db: AssistantDb; close: () => Promise<void> };
  try {
    handle = await open();
  } catch (err) {
    throw new ControlPlaneApiError(503, 'auth_store_busy', `Cannot open the auth database (${err instanceof Error ? err.message : String(err)}). Stop the server and try again.`, true, 'pa auth status');
  }
  try {
    const store = new AuthStore();
    await store.attach(handle.db);
    return await runAuthCommand(store, sub, arg);
  } finally {
    await handle.close();
  }
}
