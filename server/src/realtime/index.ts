export type RealtimeState = 'active' | 'interrupted' | 'muted_locked' | 'expired';
export interface RealtimeSessionTicket { session_id: string; ephemeral_token_ref?: string; provider_kind: 'openai_realtime' | 'gemini_live' | 'cloud_stt_tts'; barge_in_enabled: true; expires_at: string; state: RealtimeState; owner: string; revision?: number }
export interface VisionExtractionItem { summary: string; suggested_todos: string[]; artifact_markdown: string; redacted: boolean }
export interface VisionInput { kind: 'screen' | 'window' | 'whiteboard'; capture_ref?: string; device_locked?: boolean; summary?: string; suggested_todos?: string[]; artifact_markdown?: string }
export class RealtimeService {
  readonly sessions = new Map<string, RealtimeSessionTicket>();
  constructor(private readonly now = () => Date.now()) {}
  createSession(owner: string, provider_kind: RealtimeSessionTicket['provider_kind'] = 'cloud_stt_tts', ttlMs = 60_000) { const id = `rt_${crypto.randomUUID()}`, ticket: RealtimeSessionTicket = { session_id: id, ephemeral_token_ref: `rt_tok_${crypto.randomUUID()}`, provider_kind, barge_in_enabled: true, expires_at: new Date(this.now() + ttlMs).toISOString(), state: 'active', owner, revision: 1 }; this.sessions.set(id, ticket); return { ...ticket }; }
  interrupt(owner: string, id: string) { const s = this.session(owner, id); s.state = 'interrupted'; s.revision = (s.revision ?? 0) + 1; return this.public(s); }
  onDeviceLockChanged(owner: string, locked: boolean) { for (const s of this.sessions.values()) if (s.owner === owner && s.state === 'active' && locked) { s.state = 'muted_locked'; delete s.ephemeral_token_ref; s.revision = (s.revision ?? 0) + 1; } return this.list(owner); }
  list(owner: string) { return [...this.sessions.values()].filter((s) => s.owner === owner).map((s) => this.public(s)); }
  extractVision(owner: string, input: VisionInput, _idempotencyKey: string): VisionExtractionItem { if (!owner) throw new Error('owner_required'); // SAFETY: runtime boundary accepts JSON and checks forbidden audio keys before use.
    const raw = input as unknown as Record<string, unknown>; if ('audio' in raw || 'audio_bytes' in raw || 'raw_audio' in raw) throw new Error('raw_audio_forbidden'); if (input.device_locked === true) return { summary: 'Capture unavailable while device is locked.', suggested_todos: [], artifact_markdown: '', redacted: true }; return { summary: input.summary ?? 'Structured capture summary unavailable.', suggested_todos: input.suggested_todos ?? [], artifact_markdown: input.artifact_markdown ?? '', redacted: false }; }
  private session(owner: string, id: string) { const s = this.sessions.get(id); if (!s || s.owner !== owner) throw new Error('session_not_found'); if (new Date(s.expires_at).getTime() <= this.now()) { s.state = 'expired'; throw new Error('session_expired'); } return s; }
  private public(s: RealtimeSessionTicket) { const copy = { ...s }; if (copy.state === 'muted_locked') delete copy.ephemeral_token_ref; return copy; }
}
export async function createVisionDigest(value: string) { const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)); return `sha256:${[...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join('')}`; }
export interface RouteServices { realtime: RealtimeService; pairing?: { createPairingTicket: Function; claimPairingTicket: Function; revokeCompanion: Function; listCompanions: Function; touchCompanion: Function }; pluginHost?: { listPlugins: Function; installPlugin: Function; enablePlugin: Function; disablePlugin: Function; killSwitchPlugin: Function } }
export async function handlePluginAndRealtimeRoutes(request: Request, url: URL, owner: string, services: RouteServices): Promise<Response | undefined> {
  try {
    if (url.pathname === '/v1/realtime/sessions' && request.method === 'POST') { const body = await request.json().catch(() => ({})); return Response.json(services.realtime.createSession(owner, body.provider_kind)); }
    const match = url.pathname.match(/^\/v1\/realtime\/sessions\/([^/]+)\/interrupt$/); if (match && request.method === 'POST') return Response.json(services.realtime.interrupt(owner, match[1]));
    if (url.pathname === '/v1/multimodal/vision-extract' && request.method === 'POST') return Response.json(services.realtime.extractVision(owner, await request.json(), request.headers.get('Idempotency-Key') ?? ''));
    if (services.pairing && url.pathname === '/v1/pairing/tickets' && request.method === 'POST') { const body = await request.json().catch(() => ({})); return Response.json(services.pairing.createPairingTicket(owner, body.locked === true)); }
    const claim = url.pathname.match(/^\/v1\/pairing\/tickets\/([^/]+)\/claim$/); if (claim && services.pairing && request.method === 'POST') { const body = await request.json(); return Response.json(await services.pairing.claimPairingTicket(owner, claim[1], body.pairing_code, body.public_key, body.label)); }
    if (services.pairing && url.pathname === '/v1/pairing/companions' && request.method === 'GET') return Response.json({ companions: services.pairing.listCompanions(owner) });
    const companion = url.pathname.match(/^\/v1\/pairing\/companions\/([^/]+)$/);
    if (companion && services.pairing && request.method === 'POST') return Response.json(services.pairing.touchCompanion(owner, companion[1]));
    if (companion && services.pairing && request.method === 'DELETE') return Response.json(services.pairing.revokeCompanion(owner, companion[1]));
    const plugin = url.pathname.match(/^\/v1\/plugins(?:\/([^/]+)\/([^/]+))?$/); if (services.pluginHost && plugin) { const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {}; const id = plugin[1]; const action = plugin[2]; if (!id && request.method === 'GET') return Response.json(services.pluginHost.listPlugins(owner)); if (id && action === 'install') return Response.json(await services.pluginHost.installPlugin(owner, body)); if (id && action === 'enable') return Response.json(services.pluginHost.enablePlugin(owner, id, body.expected_revision)); if (id && action === 'disable') return Response.json(services.pluginHost.disablePlugin(owner, id, body.expected_revision)); if (id && action === 'kill') return Response.json(services.pluginHost.killSwitchPlugin(owner, id, body.expected_revision)); }
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'request_failed' }, { status: 400 }); }
  return undefined;
}
export default RealtimeService;
