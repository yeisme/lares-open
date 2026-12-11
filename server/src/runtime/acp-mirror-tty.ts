/**
 * herdr「lares 镜像」标签页里跑的小终端：跟随 ACP 线程转录，输入一行就投递给同一 Bot。
 * 用法：bun acp-mirror-tty.ts <转录.log> <令牌文件> <回写 URL>
 * 令牌每次发送时从 0600 文件现读，不进命令行、不进屏幕；控制面重签后无需重开标签页。
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';

export type MirrorPostResult = { ok: true } | { ok: false; message: string };

/** 投递一行；纯函数式依赖注入，便于测试 */
export async function postMirrorInput(
  url: string,
  tokenFile: string,
  text: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MirrorPostResult> {
  let token: string | undefined;
  try {
    token = (JSON.parse(readFileSync(tokenFile, 'utf8')) as { token?: string }).token;
  } catch {
    token = undefined;
  }
  if (!token) return { ok: false, message: '没有可用的回写令牌：在 Lares 里给这个 Bot 发一条消息后重试' };
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-lares-mirror-token': token,
        'idempotency-key': `mirror-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      },
      body: JSON.stringify({ body: text }),
    });
    if (res.ok) return { ok: true };
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    return { ok: false, message: `${res.status} ${err.message ?? err.error ?? '投递失败'}` };
  } catch (e) {
    return { ok: false, message: `连不上 Lares：${e instanceof Error ? e.message : String(e)}` };
  }
}

/** 读文件新增部分；文件被截断时从头读 */
export function readAppended(path: string, offset: number): { text: string; offset: number } {
  if (!existsSync(path)) return { text: '', offset: 0 };
  const size = statSync(path).size;
  const from = size < offset ? 0 : offset;
  if (size === from) return { text: '', offset: from };
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(size - from);
    readSync(fd, buf, 0, buf.length, from);
    return { text: buf.toString('utf8'), offset: size };
  } finally {
    closeSync(fd);
  }
}

if (import.meta.main) {
  const [log, tokenFile, url] = process.argv.slice(2);
  if (!log || !tokenFile || !url) {
    console.error('usage: acp-mirror-tty <log> <token-file> <input-url>');
    process.exit(2);
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: '\x1b[2m›\x1b[0m ' });
  let offset = 0;
  const pump = () => {
    const next = readAppended(log, offset);
    offset = next.offset;
    if (!next.text) return;
    process.stdout.write(`\r\x1b[K${next.text}`);
    rl.prompt(true);
  };
  rl.prompt();
  pump();
  setInterval(pump, 250);
  rl.on('line', async (line) => {
    const text = line.trim();
    if (!text) return rl.prompt();
    const res = await postMirrorInput(url, tokenFile, text);
    process.stdout.write(res.ok ? '\x1b[2m（已投递，等待回合）\x1b[0m\n' : `\x1b[31m${res.message}\x1b[0m\n`);
    rl.prompt();
  });
  rl.on('close', () => process.exit(0));
}
