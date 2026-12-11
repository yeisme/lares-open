import tls from 'node:tls';
import net from 'node:net';
import { once } from 'node:events';
import { isPrivateEgressAllowed, resolveSafeOutboundUrl } from './egress.js';
import { conflict, invalid, providerFailed, uncertain, type Config, type Inbound } from './connector-types.js';

const MAX_MAIL = 1024 * 1024;
const address = (v: string) => /^[^\s<>@,;:\x00-\x1f]+@[^\s<>@,;:\x00-\x1f]+$/.test(v);
export function validateEmail(c: Config) {
  for (const kind of ['imap', 'smtp']) {
    const host = c[kind + '_host'];
    const port = c[kind + '_port'];
    if (host && !/^[a-z\d.-]+$/i.test(host)) throw invalid('Invalid mail host.');
    if (port && (!/^\d+$/.test(port) || +port < 1 || +port > 65535)) throw invalid('Invalid mail port.');
  }
  if (c.from && !address(c.from)) throw invalid('Invalid sender address.');
}

function mailTLS(host: string): tls.ConnectionOptions {
  return { ...(net.isIP(host) ? {} : { servername: host }), rejectUnauthorized: true,
    checkServerIdentity: (_, cert) => tls.checkServerIdentity(host, cert) };
}

class MailSession {
  private buffer = Buffer.alloc(0);
  private timer: ReturnType<typeof setTimeout>;
  constructor(private socket: net.Socket) {
    this.timer = setTimeout(() => this.socket.destroy(new Error('mail_timeout')), 20000);
    socket.on('error', () => {}); // close wakes a pending reader
  }
  close() { clearTimeout(this.timer); this.socket.destroy(); }
  async startTLS(host: string) {
    const secure = tls.connect({ socket: this.socket, ...mailTLS(host) });
    this.socket = secure;
    secure.on('error', () => {});
    await once(secure, 'secureConnect');
  }
  write(line: string) { this.socket.write(line + '\r\n'); }
  private async more() {
    if (this.socket.destroyed || this.socket.readableEnded) throw providerFailed();
    const chunk = this.socket.read() as Buffer | null;
    if (chunk) {
      if (this.buffer.length + chunk.length > MAX_MAIL + 65536) throw invalid('Email too large.');
      this.buffer = Buffer.concat([this.buffer, chunk]);
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => { this.socket.off('readable', ready); this.socket.off('close', failed); this.socket.off('end', failed); };
      const ready = () => { cleanup(); resolve(); };
      const failed = () => { cleanup(); reject(providerFailed()); };
      this.socket.once('readable', ready).once('close', failed).once('end', failed);
    });
  }
  async line() {
    let end: number;
    while ((end = this.buffer.indexOf('\r\n')) < 0) {
      if (this.buffer.length > 65536) throw providerFailed();
      await this.more();
    }
    const line = this.buffer.subarray(0, end).toString();
    this.buffer = this.buffer.subarray(end + 2);
    return line;
  }
  async smtp(expected: number, command?: string) {
    if (command) this.write(command);
    for (let i = 0; i < 100; i++) {
      const line = await this.line();
      if (Number(line.slice(0, 3)) !== expected) throw providerFailed();
      if (line[3] === ' ' || line.length === 3) return;
      if (line[3] !== '-') throw providerFailed();
    }
    throw providerFailed();
  }
  async imap(command: string) {
    this.write('A1 ' + command);
    const lines: string[] = [];
    let literal: Buffer | undefined;
    for (let i = 0; i < 1024; i++) {
      const line = await this.line();
      if (/^A1 OK\b/i.test(line)) return { lines, literal };
      if (/^(A1 |\* BYE)/i.test(line)) throw providerFailed();
      lines.push(line);
      const size = line.match(/\{(\d+)\}$/)?.[1];
      if (size) {
        const n = Number(size);
        if (n > MAX_MAIL) throw invalid('Email too large.');
        while (this.buffer.length < n) await this.more();
        literal = this.buffer.subarray(0, n);
        this.buffer = this.buffer.subarray(n);
      }
    }
    throw providerFailed();
  }
}

async function authenticated<T>(kind: 'imap' | 'smtp', c: Config, work: (session: MailSession) => Promise<T>) {
  const host = c[kind + '_host'];
  const user = c[kind + '_username'] || c.username;
  const pass = c[kind + '_password'] || c.password;
  if (!host || !user || !pass) throw conflict('mail_credentials_missing');
  const port = Number(c[kind + '_port'] || (kind === 'imap' ? 993 : 465));
  const target = await resolveSafeOutboundUrl('https://' + host + ':' + port, { allowPrivate: isPrivateEgressAllowed() });
  const startTLS = kind === 'smtp' && port === 587;
  const socket = startTLS ? net.connect(port, target.address) : tls.connect({ host: target.address, port, ...mailTLS(host) });
  const session = new MailSession(socket);
  try {
    await once(socket, startTLS ? 'connect' : 'secureConnect');
    if (kind === 'imap') {
      if (!/^\* OK\b/i.test(await session.line())) throw providerFailed();
      const quote = (v: string) => '"' + v.replace(/["\\]/g, '\\$&') + '"';
      await session.imap('LOGIN ' + quote(user) + ' ' + quote(pass));
    } else {
      await session.smtp(220);
      await session.smtp(250, 'EHLO lares.local');
      if (startTLS) {
        await session.smtp(220, 'STARTTLS');
        await session.startTLS(host);
        await session.smtp(250, 'EHLO lares.local');
      }
      await session.smtp(235, 'AUTH PLAIN ' + Buffer.from('\0' + user + '\0' + pass).toString('base64'));
    }
    return await work(session);
  } finally { session.close(); }
}

export async function probeEmail(c: Config) {
  await authenticated('imap', c, s => s.imap('EXAMINE INBOX'));
  await authenticated('smtp', c, s => s.smtp(250, 'NOOP'));
}

function decodeText(raw: string, encoding: string, charset = 'utf-8') {
  const bytes = encoding === 'base64' ? Buffer.from(raw, 'base64') : Buffer.from(encoding === 'quoted-printable' ? raw.replace(/=\r?\n/g, '').replace(/=([\dA-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))) : raw, 'latin1');
  try { return new TextDecoder(charset).decode(bytes); } catch { return bytes.toString('utf8'); }
}
function headerText(s: string) {
  return s.replace(/=\?([^?]+)\?([bq])\?([^?]+)\?=/gi, (_, charset, enc, body) => decodeText(enc.toLowerCase() === 'q' ? body.replaceAll('_', ' ') : body, enc.toLowerCase() === 'b' ? 'base64' : 'quoted-printable', charset));
}
function mailPart(raw: string) {
  const end = raw.indexOf('\r\n\r\n');
  if (end < 0) throw invalid('Malformed email.');
  const headers = new Map<string, string>();
  for (const line of raw.slice(0, end).replace(/\r\n[ \t]+/g, ' ').split('\r\n')) {
    const sep = line.indexOf(':');
    if (sep > 0) headers.set(line.slice(0, sep).toLowerCase(), line.slice(sep + 1).trim());
  }
  return { headers, body: raw.slice(end + 4) };
}
function mailText(raw: string, depth = 0): string {
  if (depth > 8) return '';
  const { headers, body } = mailPart(raw);
  const type = headers.get('content-type') || 'text/plain';
  if (/^attachment/i.test(headers.get('content-disposition') || '')) return '';
  const boundary = type.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (/^multipart\//i.test(type) && boundary) {
    const parts = body.split('--' + (boundary[1] || boundary[2])).slice(1, -1).map(p => mailText(p.replace(/^\r\n/, ''), depth + 1)).filter(Boolean);
    return (/multipart\/alternative/i.test(type) ? parts[0] || '' : parts.join('\n')).trim();
  }
  if (!/^text\/(?:plain|html)\b/i.test(type)) return '';
  const value = decodeText(body, (headers.get('content-transfer-encoding') || '').toLowerCase(), type.match(/charset="?([^";\s]+)/i)?.[1]);
  return (/^text\/html/i.test(type) ? value.replace(/<[^>]*>/g, ' ') : value).trim();
}
export function normalizeEmail(raw: Buffer, uid: string): Inbound {
  const wire = raw.toString('latin1');
  const { headers } = mailPart(wire);
  const from = headers.get('from') || '';
  const reply = headers.get('reply-to') || from;
  const to = reply.match(/<([^<>]+)>\s*$/)?.[1] ?? reply.trim();
  const message = headers.get('message-id');
  return { event_id: message || uid, sender: headerText(from), subject: headerText(headers.get('subject') || '(no subject)'), body: mailText(wire), thread_ref: message, reply_to: address(to) ? to : undefined };
}

// EXAMINE and BODY.PEEK preserve unread flags across retries.
export async function syncEmail(c: Config, ingest: (msg: Inbound) => Promise<void>) {
  return authenticated('imap', c, async s => {
    const box = await s.imap('EXAMINE INBOX');
    const validity = box.lines.join(' ').match(/UIDVALIDITY (\d+)/i)?.[1];
    if (!validity) throw providerFailed();
    const found = await s.imap('UID SEARCH UNSEEN');
    const result = found.lines.find(l => /^\* SEARCH(?: |$)/i.test(l));
    if (!result) throw providerFailed();
    const ids = result.slice(8).trim().split(/\s+/).filter(Boolean);
    for (const uid of ids) {
      if (!/^\d+$/.test(uid)) throw providerFailed();
      const { literal } = await s.imap('UID FETCH ' + uid + ' (BODY.PEEK[])');
      if (!literal) throw providerFailed();
      await ingest(normalizeEmail(literal, validity + ':' + uid));
    }
    return ids.length;
  });
}
export async function replyEmail(c: Config, item: { reply_to?: string; subject: string; thread_ref?: string }, text: string, beforeSend?: () => void) {
  const from = c.from || c.smtp_username || c.username;
  const to = item.reply_to;
  if (!from || !address(from) || !to || !address(to)) throw conflict('mail_address_missing');
  await authenticated('smtp', c, async s => {
    await s.smtp(250, 'MAIL FROM:<' + from + '>');
    await s.smtp(250, 'RCPT TO:<' + to + '>');
    await s.smtp(354, 'DATA');
    const subject = Buffer.from('Re: ' + item.subject).toString('base64');
    const thread = item.thread_ref && /^<[^<>\s]+>$/.test(item.thread_ref) ? ['In-Reply-To: ' + item.thread_ref, 'References: ' + item.thread_ref] : [];
    const lines = ['From: ' + from, 'To: ' + to, 'Date: ' + new Date().toUTCString(), 'Subject: =?UTF-8?B?' + subject + '?=', ...thread, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', ...(Buffer.from(text).toString('base64').match(/.{1,76}/g) || []), '.'];
    beforeSend?.();
    s.write(lines.join('\r\n'));
    try { await s.smtp(250); } catch { throw uncertain(); }
  });
}
