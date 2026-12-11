import type { ControlPlane } from '../core.js';
import { fleetFor } from './service.js';
import { forwardWsHandler, type ForwardWsData } from './forwards.js';

export type FleetTerminalWsData = {
  kind?: 'terminal';
  control: ControlPlane;
  owner: string;
  thread_ref: string;
  mode?: 'raw' | 'raster' | 'auto';
  cols?: number;
  rows?: number;
  ready?: Promise<{
    mode: 'raw' | 'raster';
    resize_supported: boolean;
    detach: () => Promise<void>;
    input: (p: { text?: string; keys?: string[] }) => Promise<void>;
    inputRaw?: (dataB64: string) => Promise<void>;
    resize?: (cols: number, rows: number) => Promise<void>;
  } | undefined>;
  session?: { detach: () => Promise<void> };
  closed?: boolean;
};

export type FleetWsData = FleetTerminalWsData | ForwardWsData;
const MAX_MESSAGE = 64 * 1024;

function isForwardWs(d: FleetWsData): d is ForwardWsData {
  return d.kind === 'forward_tcp' || d.kind === 'forward_proxy_ws';
}

/** WebSocket handler wired into Bun.serve; handles terminal streams (raw PTY & raster), TCP forwards, and proxy WebSockets. */
export const fleetWebSocketHandler = {
  open(ws: Bun.ServerWebSocket<FleetWsData>) {
    if (isForwardWs(ws.data)) {
      forwardWsHandler.open(ws as Bun.ServerWebSocket<ForwardWsData>);
      return;
    }
    const d = ws.data as FleetTerminalWsData;
    let seq = 0;
    let rawSeq = 0;
    d.ready = fleetFor(d.control).attachTerminal(
      d.owner,
      d.thread_ref,
      (f) => {
        try { ws.send(JSON.stringify({ type: 'frame', seq: f.seq || ++seq, text: f.text })); } catch { /* socket closing */ }
      },
      {
        ...(d.mode ? { mode: d.mode } : {}),
        ...(d.cols ? { cols: d.cols } : {}),
        ...(d.rows ? { rows: d.rows } : {}),
        onData: (chunk) => {
          try { ws.send(JSON.stringify({ type: 'data', seq: chunk.seq || ++rawSeq, data_b64: chunk.data_b64 })); } catch { /* socket closing */ }
        },
      },
    ).then(async (s) => {
      if (d.closed) { await s.detach(); return undefined; }
      d.session = s;
      try {
        ws.send(JSON.stringify({
          type: 'state',
          status: s.thread.status,
          observability: s.thread.observability,
          stream_mode: s.mode,
          resize_supported: s.resize_supported,
        }));
        if (s.initial_b64) ws.send(JSON.stringify({ type: 'data', seq: 0, data_b64: s.initial_b64, initial: true }));
        if (s.history && !(s.mode === 'raw' && s.initial_b64)) ws.send(JSON.stringify({ type: 'history', text: s.history }));
      } catch { /* socket closing */ }
      return s;
    }, (err: { code?: string; message?: string }) => {
      try {
        ws.send(JSON.stringify({ type: 'error', code: err.code ?? 'attach_failed', message: err.message ?? 'attach failed' }));
        ws.close(1011, 'attach_failed');
      } catch (sendErr) {
        console.warn('fleet terminal ws close failed:', (sendErr as Error)?.message ?? 'closed');
      }
      return undefined;
    });
  },
  async message(ws: Bun.ServerWebSocket<FleetWsData>, raw: string | Buffer) {
    if (isForwardWs(ws.data)) {
      forwardWsHandler.message(ws as Bun.ServerWebSocket<ForwardWsData>, raw);
      return;
    }
    const d = ws.data as FleetTerminalWsData;
    const text = typeof raw === 'string' ? raw : raw.toString('utf8');
    if (text.length > MAX_MESSAGE) { ws.close(1009, 'message_too_large'); return; }
    let msg: any;
    try { msg = JSON.parse(text); } catch { ws.send(JSON.stringify({ type: 'error', code: 'invalid_argument', message: 'JSON expected' })); return; }
    const session = await d.ready;
    if (!session) return;
    try {
      if (msg?.type === 'raw_input' && typeof msg.data_b64 === 'string' && msg.data_b64.length > 0 && msg.data_b64.length <= MAX_MESSAGE) {
        await session.inputRaw?.(msg.data_b64);
      } else if (msg?.type === 'input' && typeof msg.text === 'string') {
        await session.input({ text: msg.text });
      } else if (msg?.type === 'keys' && Array.isArray(msg.keys) && msg.keys.length <= 64 && msg.keys.every((k: unknown) => typeof k === 'string' && k.length <= 32)) {
        await session.input({ keys: msg.keys });
      } else if (msg?.type === 'resize' && Number.isInteger(msg.cols) && Number.isInteger(msg.rows) && msg.cols >= 20 && msg.cols <= 300 && msg.rows >= 8 && msg.rows <= 120) {
        await session.resize?.(msg.cols, msg.rows);
      } else {
        ws.send(JSON.stringify({ type: 'error', code: 'invalid_argument', message: 'expected {type:"raw_input",data_b64}, {type:"input",text}, {type:"keys",keys:[...]} or {type:"resize",cols,rows}' }));
      }
    } catch (err) {
      ws.send(JSON.stringify({ type: 'error', code: (err as { code?: string }).code ?? 'input_failed', message: (err as Error).message }));
    }
  },
  close(ws: Bun.ServerWebSocket<FleetWsData>) {
    if (isForwardWs(ws.data)) {
      forwardWsHandler.close(ws as Bun.ServerWebSocket<ForwardWsData>);
      return;
    }
    const d = ws.data as FleetTerminalWsData;
    d.closed = true;
    void d.session?.detach();
  },
};
