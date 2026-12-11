// `bun run demo`: in-memory sample workspace, fake Hermes, loopback only, no paid or external calls.
import { buildDemoControlPlane, DEMO_OWNER } from '../src/demo.js';

process.env.PA_PERSISTENCE = 'memory';
process.env.HERMES_MODE = 'fake';
process.env.PA_AUTH_MODE = 'dev_owner';
process.env.PA_OWNER_REF = DEMO_OWNER;
process.env.PA_SCHEDULER_ENABLED = 'true';
delete process.env.NODE_ENV;

const { createServer } = await import('../src/core.js');
const { startScheduler } = await import('../src/runtime/scheduler.js');
const { existsSync } = await import('node:fs');
const { resolve } = await import('node:path');

const control = buildDemoControlPlane();
const port = Number(process.env.PORT ?? 8787);
const server = createServer(control, port, '127.0.0.1');
const scheduler = startScheduler(control, DEMO_OWNER);

const webDist = process.env.WEB_DIST_DIR ?? resolve(import.meta.dir, '../../apps/web/dist');
const hasWeb = existsSync(resolve(webDist, 'index.html'));
console.log(`Personal Assistant demo (in-memory, fake Hermes, loopback only)`);
console.log(`Open: http://127.0.0.1:${server.port}/${hasWeb ? '#/today' : 'healthz'}`);
if (!hasWeb) console.log('Web build not found. Build the web client (bun run build:web) or set WEB_DIST_DIR; the API is still up.');

const shutdown = async () => {
  await scheduler.stop();
  control.dispose();
  server.stop();
  process.exit(0);
};
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
