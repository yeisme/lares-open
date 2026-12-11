import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { CORS_HEADERS } from '../http/responses.js';

export type AcpAuthStatusItem = {
  runtime_ref: string;
  display_name: string;
  installed: boolean;
  auth_state: 'logged_in' | 'needs_login' | 'not_installed' | 'unknown';
  login_status: 'logged_in' | 'needs_login' | 'not_installed' | 'unknown';
  login_command: string;
  checked_at: string;
};
export type AcpAuthEntry = { runtime_ref: string; display_name: string; command: string; login_command: string };
export type AcpLoginProbeState = 'logged_in' | 'needs_login' | 'unknown';
export type AcpLoginProbe = (entry: AcpAuthEntry) => Promise<AcpLoginProbeState> | AcpLoginProbeState;
let loginProbeHook: AcpLoginProbe | undefined;
export function setAcpLoginProbeForTests(probe: AcpLoginProbe | undefined): void { loginProbeHook = probe; }
const ACP_AUTH_ALLOWLIST: readonly AcpAuthEntry[] = [
  { runtime_ref: 'rt_claude_code', display_name: 'Claude Code (ACP)', command: 'claude', login_command: 'claude login' },
  { runtime_ref: 'rt_codex', display_name: 'Codex', command: 'codex', login_command: 'codex login' },
  { runtime_ref: 'rt_gemini', display_name: 'Gemini CLI (ACP)', command: 'gemini', login_command: 'gemini auth login' },
  { runtime_ref: 'rt_opencode', display_name: 'OpenCode (ACP)', command: 'opencode', login_command: 'opencode auth login' },
];
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { ...CORS_HEADERS, ...headers } });
async function runLoginProbe(entry: AcpAuthEntry): Promise<AcpLoginProbeState> {
  if (loginProbeHook) {
    try { return await Promise.race([Promise.resolve(loginProbeHook(entry)), new Promise<AcpLoginProbeState>((resolve) => setTimeout(() => resolve('unknown'), 2000))]); } catch { return 'unknown'; }
  }
  const args = entry.runtime_ref === 'rt_gemini' ? ['auth', 'status'] : entry.runtime_ref === 'rt_opencode' ? ['auth', 'list'] : entry.runtime_ref === 'rt_codex' ? ['login', 'status'] : ['auth', 'status'];
  let child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    child = Bun.spawn([entry.command, ...args], { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
    const timeout = setTimeout(() => { try { child?.kill(); } catch {} }, 1900);
    const code = await Promise.race([child.exited, new Promise<number>((resolve) => setTimeout(() => resolve(-1), 2000))]);
    clearTimeout(timeout);
    if (code === -1) { try { child.kill(); } catch {} return 'unknown'; }
    const output = child.stdout && typeof child.stdout !== 'number' ? await new Response(child.stdout).text().catch(() => '') : '';
    const error = child.stderr && typeof child.stderr !== 'number' ? await new Response(child.stderr).text().catch(() => '') : '';
    const text = `${output}\n${error}`.toLowerCase();
    if (code === 0 && /(logged[ -]?in|authenticated|signed[ -]?in|valid session)/i.test(text) && !/(not logged|login required|sign in|unauthenticated)/i.test(text)) return 'logged_in';
    if (/(not logged|login required|sign in|unauthenticated|未登录|登录)/i.test(text)) return 'needs_login';
    return 'unknown';
  } catch { return 'unknown'; }
}
async function statusFor(entry: AcpAuthEntry, control: ControlPlane): Promise<AcpAuthStatusItem> {
  const driver = control.runtimes.get(entry.runtime_ref);
  let installed = Boolean(Bun.which(entry.command));
  if (loginProbeHook) installed = true;
  let authState: AcpAuthStatusItem['auth_state'] = installed ? 'unknown' : 'not_installed';
  try {
    const state = driver?.probe().state;
    if (state && state !== 'not_installed') installed = true;
    if (state === 'not_installed' && !loginProbeHook) installed = false;
    if (!installed) authState = 'not_installed';
  } catch { authState = installed ? 'unknown' : 'not_installed'; }
  if (installed) authState = await runLoginProbe(entry);
  return { runtime_ref: entry.runtime_ref, display_name: driver?.display_name ?? entry.display_name, installed, auth_state: authState, login_status: authState, login_command: entry.login_command, checked_at: new Date().toISOString() };
}
export async function dispatchAcpAuthRoutes(request: Request, url: URL, _owner: string, control: ControlPlane): Promise<Response | undefined> {
  if (url.pathname === '/v1/runtimes/acp/auth-status') {
    if (request.method !== 'GET') throw new ControlPlaneApiError(405, 'method_not_allowed', 'Unsupported ACP auth method.');
    return json({ items: await Promise.all(ACP_AUTH_ALLOWLIST.map((entry) => statusFor(entry, control))) }, 200, { 'cache-control': 'no-store' });
  }
  const match = /^\/v1\/runtimes\/acp\/([^/]+)\/login$/.exec(url.pathname);
  if (!match) return undefined;
  if (request.method !== 'POST') throw new ControlPlaneApiError(405, 'method_not_allowed', 'Unsupported ACP login method.');
  let runtimeRef: string;
  try { runtimeRef = decodeURIComponent(match[1]!); } catch { throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid ACP runtime reference.'); }
  const entry = ACP_AUTH_ALLOWLIST.find((candidate) => candidate.runtime_ref === runtimeRef);
  if (!entry) throw new ControlPlaneApiError(404, 'not_found', 'ACP runtime is not available.');
  control.assertWritable();
  const item = await statusFor(entry, control);
  if (!item.installed) throw new ControlPlaneApiError(400, 'runtime_not_installed', 'ACP runtime is not installed.');
  const herdrHint = 'Use Herdr to open the owner node terminal and run the fixed login command. Do not paste credentials into Lares.';
  return json({ ok: true, runtime_ref: runtimeRef, auth_state: item.auth_state, login_status: item.auth_state, login_command: item.login_command, instructions: 'Run “' + item.login_command + '” in a trusted terminal, then refresh auth status.', herdr_hint: herdrHint, herdr_command: herdrHint }, 200, { 'cache-control': 'no-store' });
}
export { ACP_AUTH_ALLOWLIST };
