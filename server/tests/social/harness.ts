import { ControlPlane, createServer } from '../../src/core.js';
import { socialHub } from '../../src/social/routes.js';

export function boot(owner = 'alice') {
  const control = new ControlPlane();
  const server = createServer(control, 0);
  const hub = socialHub(control);
  const call = async (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`http://localhost:${server.port}${path}`, {
      method,
      headers: { 'x-user-ref': owner, 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = (await res.json().catch(() => null)) as any;
    return { status: res.status, j, headers: res.headers };
  };
  const lock = (v: boolean) => control.store.deviceLocked.set(owner, v);
  const newSpace = async (archetype: 'company' | 'family' | 'town', name: string = archetype) => {
    const r = await call('/v1/social/spaces', 'POST', { archetype, name });
    const snap = await call(`/v1/social/spaces/${r.j.space.ref}`);
    return { ref: r.j.space.ref as string, groups: snap.j.groups as any[], roster: snap.j.roster as any[] };
  };
  return { control, server, hub, call, lock, newSpace, stop: () => server.stop(true) };
}
