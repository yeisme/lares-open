import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createServer, ControlPlane, FakeHermesAdapter } from '../src/core.js';

const owner = 'workbench-stream-test';
let control: ControlPlane;
let server: ReturnType<typeof createServer>;
beforeAll(() => { control = new ControlPlane(undefined, new FakeHermesAdapter()); server = createServer(control, 0, '127.0.0.1'); });
afterAll(() => server.stop(true));
const request = (headers: HeadersInit = {}) => fetch('http://127.0.0.1:' + server.port + '/api/v1/workbench/stream', { headers: { 'x-user-ref': owner, ...headers } });
const emit = (count: number) => { for (let i = 0; i < count; i += 1) control.store.emit('tool.call', 'stream-' + i, { owner_ref: owner }, { kind: 'tool.call', tool: 'Read', status: 'ok' }); };
const readChunk = async (response: Response) => {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (!text.includes('\n\n')) {
    const result = await reader.read();
    if (result.done) break;
    text += decoder.decode(result.value, { stream: true });
  }
  await reader.cancel();
  return text;
};

describe('Workbench SSE stream', () => {
  test('batches events and uses the documented SSE content type', async () => {
    emit(2);
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const first = await readChunk(response);
    expect(first).toContain('event: batch');
    expect(first).toContain('"events"');
    expect(first).not.toContain('event: ping');
  });

  test('continues after Last-Event-ID and resets an unknown cursor', async () => {
    emit(1);
    const list = control.store.events.filter((event) => event.correlation.owner_ref === owner);
    const last = Number(list.at(-1)!.cursor);
    emit(1);
    const resumed = await readChunk(await request({ 'Last-Event-ID': String(last) }));
    expect(resumed).toContain('event: batch');
    const reset = await readChunk(await request({ 'Last-Event-ID': '999999' }));
    expect(reset).toContain('event: reset');
    expect(reset).toContain('cursor_not_found');
  });

  test('keeps newest 200 events and reports dropped rows', async () => {
    emit(205);
    const first = await readChunk(await request());
    const payload = JSON.parse(first.split('\n').find((line) => line.startsWith('data: ') && line.includes('"events"'))!.slice(6)) as { events: unknown[]; dropped: number };
    expect(payload.events).toHaveLength(200);
    expect(payload.dropped).toBeGreaterThanOrEqual(5);
  });
});
