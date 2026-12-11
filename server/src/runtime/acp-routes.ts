import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { jsonWithCors } from '../http/responses.js';
import { AcpRuntime } from './acp.js';

export type { AcpSessionSnapshot } from './session-process-pool.js';

export async function dispatchAcpRoutes(request: Request, url: URL, owner: string, control: ControlPlane) {
  const match = /^[/]v1[/]runtimes[/]acp[/]sessions(?:[/]([^/]+)[/]restart)?$/.exec(url.pathname);
  if (!match) return;
  const restart = match[1];
  if (request.method !== (restart ? 'POST' : 'GET')) {
    throw new ControlPlaneApiError(405, 'method_not_allowed', 'Unsupported ACP session method.');
  }
  if (!owner.trim()) throw new ControlPlaneApiError(401, 'unauthorized', 'An authenticated owner is required.');
  const drivers = control.listRuntimeAdapters().map(spec => control.runtimes.get(spec.runtime_ref))
    .filter((driver): driver is AcpRuntime => driver instanceof AcpRuntime);
  const ownsThread = (thread: string) => thread.startsWith('bot:')
    ? control.store.bots.get(thread.slice(4))?.owner_ref === owner
    : thread.startsWith('team:') && control.store.agentTeams.get(thread.slice(5))?.owner_ref === owner;
  const sessions = [...new Set(drivers)].flatMap(driver => driver.snapshot(owner, ownsThread).map(item => ({ driver, item })));
  const headers = { 'cache-control': 'no-store' };
  if (!restart) return jsonWithCors({ items: sessions.map(({ item }) => item) }, { headers });
  let id: string;
  try { id = decodeURIComponent(restart); } catch { throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid session ID.'); }
  const matches = sessions.filter(({ item }) => item.session_id === id);
  if (!matches.length) throw new ControlPlaneApiError(404, 'not_found', 'ACP session not found.');
  if (matches.length > 1) throw new ControlPlaneApiError(409, 'ambiguous_session', 'Multiple sessions use this ID.');
  control.assertWritable();
  if (control.store.killSwitches.runtime) throw new ControlPlaneApiError(503, 'runtime_unavailable', 'Runtime is disabled.');
  const { driver } = matches[0];
  const replacement = await driver.restart(id, owner, ownsThread);
  return jsonWithCors({ ok: true, session_id: replacement, restarted_at: new Date().toISOString() }, { headers });
}
