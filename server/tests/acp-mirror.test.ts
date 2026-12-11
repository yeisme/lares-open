import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpHerdrMirror, ACP_MIRROR_WORKSPACE_LABEL, acpMirrorEnabled } from '../src/runtime/acp-mirror.js';
import { HerdrWorkspaceClient } from '../src/runtime/herdr-workspace.js';
import { postMirrorInput, readAppended } from '../src/runtime/acp-mirror-tty.js';
import { createSeededControlPlane, createServer } from '../src/core.js';

// 假的 herdr server：记录调用，tab.create 后 pane.list 里出现这个 tab 的根面板
const dir = mkdtempSync(join(tmpdir(), 'lares-acp-mirror-'));
const sockPath = join(dir, 'herdr.sock');
const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
let server: Server;
const tabsInM: { tab_id: string; label: string }[] = [];
let created = false;

beforeAll(async () => {
  server = createNetServer((sock) => {
    let buf = '';
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const msg = JSON.parse(buf.slice(0, nl)) as { id: string; method: string; params: Record<string, unknown> };
      calls.push({ method: msg.method, params: msg.params });
      const result: Record<string, unknown> =
        msg.method === 'workspace.list' ? { workspaces: [{ workspace_id: 'w1', label: '1 lares' }, ...(created ? [{ workspace_id: 'wM', label: `2 ${ACP_MIRROR_WORKSPACE_LABEL}` }] : [])] }
        : msg.method === 'workspace.create' ? ((created = true), { type: 'workspace_created', workspace: { workspace_id: 'wM' } })
        : msg.method === 'tab.list' ? { tabs: msg.params.workspace_id === 'wM' ? tabsInM : [] }
        : msg.method === 'tab.create' ? { type: 'tab_created', tab: { tab_id: 'wM:t2', workspace_id: 'wM' } }
        : msg.method === 'pane.list' ? { panes: [{ pane_id: 'wM:p1', tab_id: 'wM:t1' }, { pane_id: 'wM:p2', tab_id: 'wM:t2' }] }
        : {};
      sock.write(`${JSON.stringify({ id: msg.id, result })}\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(sockPath, resolve));
});
afterAll(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('ACP herdr mirror', () => {
  test('is opt-in', () => {
    expect(acpMirrorEnabled({})).toBe(false);
    expect(acpMirrorEnabled({ PA_ACP_HERDR_MIRROR: '1' })).toBe(true);
  });

  test('writes a redacted transcript and opens one read-only tail tab per thread', async () => {
    const client = new HerdrWorkspaceClient(sockPath);
    const mirror = new AcpHerdrMirror({ dir: join(dir, 'logs'), herdr: () => ({ client, connected: true }), cwd: '/tmp' });
    mirror.turnStart('bot:bot_dsh', '看看测试 sk-abcdefghijklmnop', 'DeepSeek 编码助手');
    mirror.step('bot:bot_dsh', { type: 'tool_call', toolCallId: 'c1', title: 'Read file', status: 'in_progress' });
    mirror.delta('bot:bot_dsh', '测试都过了');
    mirror.turnEnd('bot:bot_dsh', { status: 'done', reply: '测试都过了' });
    await Bun.sleep(50);
    // 新工作区自带的第一个标签页留给第一个镜像：改名后在它的面板里 tail
    expect(await mirror.ensureTab('bot:bot_dsh', 'DeepSeek 编码助手')).toBe('wM:t1');
    expect(calls.find((c) => c.method === 'workspace.create')?.params).toMatchObject({ label: ACP_MIRROR_WORKSPACE_LABEL, focus: false });
    expect(calls.find((c) => c.method === 'tab.rename')?.params).toEqual({ tab_id: 'wM:t1', label: 'DeepSeek 编码助手' });
    const first = calls.find((c) => c.method === 'pane.send_input')!.params;
    expect(first.pane_id).toBe('wM:p1');
    expect(String(first.text)).toContain(`tail -n +1 -F '${mirror.fileFor('bot:bot_dsh')}'`);
    expect(first.keys).toEqual(['enter']);

    const log = readFileSync(mirror.fileFor('bot:bot_dsh'), 'utf8');
    expect(log).toContain('看看测试');
    expect(log).not.toContain('sk-abcdefghijklmnop');
    expect(log).toContain('⚙ Read file [in_progress]');
    expect(log).toContain('测试都过了');

    // 第二个线程开新标签页（不抢焦点），在新标签页的面板里 tail
    expect(await mirror.ensureTab('bot:other', 'Other')).toBe('wM:t2');
    expect(calls.find((c) => c.method === 'tab.create')?.params).toMatchObject({ workspace_id: 'wM', label: 'Other', focus: false });
    expect(calls.filter((c) => c.method === 'pane.send_input').at(-1)!.params.pane_id).toBe('wM:p2');

    // 同一线程再来一回合不再开新标签页
    mirror.turnStart('bot:bot_dsh', '再来', 'DeepSeek 编码助手');
    await mirror.ensureTab('bot:bot_dsh', 'DeepSeek 编码助手');
    expect(calls.filter((c) => c.method === 'tab.create')).toHaveLength(1);

    // 重启后（新实例）找到同名标签页直接沿用，不重复建、不重复 tail
    tabsInM.push({ tab_id: 'wM:t1', label: 'DeepSeek 编码助手' });
    const sends = calls.filter((c) => c.method === 'pane.send_input').length;
    const again = new AcpHerdrMirror({ dir: join(dir, 'logs'), herdr: () => ({ client, connected: true }) });
    expect(await again.ensureTab('bot:bot_dsh', 'DeepSeek 编码助手')).toBe('wM:t1');
    expect(calls.filter((c) => c.method === 'pane.send_input').length).toBe(sends);
    expect(calls.filter((c) => c.method === 'tab.create')).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'workspace.create')).toHaveLength(1);
  });

  test('herdr offline: transcript only, no socket calls', async () => {
    const before = calls.length;
    const mirror = new AcpHerdrMirror({ dir: join(dir, 'logs2'), herdr: () => undefined });
    mirror.turnStart('bot:x', 'hi', 'X');
    expect(await mirror.ensureTab('bot:x', 'X')).toBeUndefined();
    expect(calls.length).toBe(before);
    expect(readFileSync(mirror.fileFor('bot:x'), 'utf8')).toContain('hi');
  });

  test('interactive mirror: per-thread token in a 0600 file, never on the command line, reloaded after restart', async () => {
    const logs = join(dir, 'logs3');
    const client = new HerdrWorkspaceClient(sockPath);
    const mirror = new AcpHerdrMirror({ dir: logs, herdr: () => ({ client, connected: true }), inputUrl: 'http://127.0.0.1:1/v1/acp-mirror/input' });
    expect(mirror.interactive).toBe(true);
    mirror.turnStart('bot:bot_dsh', 'hi', 'Inter', { owner: 'yeisme', botRef: 'bot_dsh' });
    // 团队线程没有单一投递目标：不签发
    mirror.turnStart('team:t1', 'hi', 'Team', { owner: 'yeisme', botRef: 'bot_dsh' });
    const tokenFile = mirror.tokenFileFor('bot:bot_dsh');
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
    expect(statSync(logs).mode & 0o777).toBe(0o700);
    const { token } = JSON.parse(readFileSync(tokenFile, 'utf8')) as { token: string };
    expect(mirror.resolveInput(token)).toEqual({ owner: 'yeisme', botRef: 'bot_dsh', threadKey: 'bot:bot_dsh' });
    expect(mirror.resolveInput('nope')).toBeUndefined();
    expect(mirror.resolveInput(null)).toBeUndefined();
    expect(() => statSync(mirror.tokenFileFor('team:t1'))).toThrow();

    await Bun.sleep(50);
    const sent = calls.filter((c) => c.method === 'pane.send_input').map((c) => String(c.params.text));
    const cmd = sent.find((t) => t.includes('acp-mirror-tty.ts'))!;
    expect(cmd).toContain(tokenFile);
    expect(cmd).not.toContain(token);
    expect(calls.find((c) => c.method === 'tab.create' && c.params.label === '⌨ Inter')).toBeTruthy();
    // 团队线程仍是只读 tail
    expect(sent.some((t) => t.includes('tail -n +1 -F') && t.includes('team_t1'))).toBe(true);

    // 重启后：旧的只读同名页（DeepSeek 编码助手）被关掉，换成可交互页
    tabsInM.length = 0;
    tabsInM.push({ tab_id: 'wM:t1', label: 'DeepSeek 编码助手' });
    const again = new AcpHerdrMirror({ dir: logs, herdr: () => ({ client, connected: true }), inputUrl: 'http://127.0.0.1:1/v1/acp-mirror/input' });
    expect(again.resolveInput(token)?.botRef).toBe('bot_dsh');
    await again.ensureTab('bot:bot_dsh', 'DeepSeek 编码助手');
    expect(calls.filter((c) => c.method === 'tab.close').map((c) => c.params.tab_id)).toEqual(['wM:t1']);
    expect(calls.at(-1)?.method).toBe('pane.send_input');
    await again.remove('bot:bot_dsh');
    expect(again.resolveInput(token)).toBeUndefined();
    expect(() => statSync(tokenFile)).toThrow();
    expect(calls.filter((c) => c.method === 'tab.close').at(-1)?.params.tab_id).toBe('wM:t2');
    // 只读模式不加载令牌
    expect(new AcpHerdrMirror({ dir: logs, herdr: () => undefined }).resolveInput(token)).toBeUndefined();
  });

  test('tty helpers: appended reads survive truncation; post reads the token from the file', async () => {
    const f = join(dir, 'tail.log');
    writeFileSync(f, 'abc');
    let r = readAppended(f, 0);
    expect(r).toEqual({ text: 'abc', offset: 3 });
    writeFileSync(f, 'abcdef');
    r = readAppended(f, r.offset);
    expect(r.text).toBe('def');
    writeFileSync(f, 'x');
    expect(readAppended(f, r.offset)).toEqual({ text: 'x', offset: 1 });
    expect(readAppended(join(dir, 'missing.log'), 5)).toEqual({ text: '', offset: 0 });

    const tf = join(dir, 'x.token');
    expect((await postMirrorInput('http://h/x', tf, 'hi')).ok).toBe(false);
    writeFileSync(tf, JSON.stringify({ token: 'tok' }));
    let seen: RequestInit | undefined;
    const ok = await postMirrorInput('http://h/x', tf, 'hi', (async (_u: unknown, init?: RequestInit) => {
      seen = init;
      return new Response('{}', { status: 202 });
    }) as typeof fetch);
    expect(ok).toEqual({ ok: true });
    expect((seen!.headers as Record<string, string>)['x-lares-mirror-token']).toBe('tok');
    expect(JSON.parse(String(seen!.body))).toEqual({ body: 'hi' });
    const bad = await postMirrorInput('http://h/x', tf, 'hi', (async () => new Response(JSON.stringify({ message: '回写令牌无效或已失效' }), { status: 401 })) as unknown as typeof fetch);
    expect(bad).toEqual({ ok: false, message: '401 回写令牌无效或已失效' });
  });

  test('POST /v1/acp-mirror/input delivers to the bound bot; bad token is 401', async () => {
    const owner = 'yeisme';
    const control = createSeededControlPlane(undefined, owner);
    const botRef = 'bot_hermes_steward';
    const mirror = new AcpHerdrMirror({ dir: join(dir, 'logs4'), herdr: () => undefined, inputUrl: 'http://127.0.0.1:1/v1/acp-mirror/input' });
    mirror.bind(`bot:${botRef}`, owner, botRef);
    control.acpMirror = mirror;
    const { token } = JSON.parse(readFileSync(mirror.tokenFileFor(`bot:${botRef}`), 'utf8')) as { token: string };
    const srv = createServer(control, 0, '127.0.0.1');
    try {
      const post = (t: string, payload = JSON.stringify({ body: '镜像里打的字' })) => fetch(`http://127.0.0.1:${srv.port}/v1/acp-mirror/input`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-lares-mirror-token': t, 'idempotency-key': `m-${t.slice(0, 4)}-${payload.length}` },
        body: payload,
      });
      expect((await post('wrong')).status).toBe(401);
      expect((await post(token, JSON.stringify({ body: 123 }))).status).toBe(400);
      expect((await post(token, JSON.stringify({}))).status).toBe(400);
      expect((await post(token, JSON.stringify({ body: 'x'.repeat(64 * 1024 + 1) }))).status).toBe(400);
      const res = await post(token);
      expect(res.status).toBe(202);
      expect(((await res.json()) as { bot_ref: string }).bot_ref).toBe(botRef);
      const msgs = control.listBotMessages(owner, botRef!) as { messages?: { body?: string }[] };
      expect(JSON.stringify(msgs)).toContain('镜像里打的字');
    } finally {
      srv.stop(true);
      control.dispose();
    }
  });
});
