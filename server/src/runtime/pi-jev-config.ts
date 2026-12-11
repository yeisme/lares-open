import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { CORS_HEADERS } from '../http/responses.js';
import { sql } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
export type PiModelConfig = { provider: string; model_id: string; reasoning_effort: 'low' | 'medium' | 'high' | 'xhigh'; temperature: number; context_window: number; fallback_chain: string[]; updated_at: string };
export type JevPolicy = { enabled: boolean; judge_model: string; eval_model: string; verifier_model: string; intent_routing: boolean; prompt_hint_assist: boolean; completion_gate_verify: boolean; max_latency_ms: number };
const piStores = new WeakMap<ControlPlane, Map<string, PiModelConfig>>();
const jevStores = new WeakMap<ControlPlane, Map<string, JevPolicy>>();
const prefDbs = new WeakMap<ControlPlane, AssistantDb>();
const prefTables = new WeakMap<ControlPlane, Promise<void>>();
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { ...CORS_HEADERS, ...headers } });
const defaultPi = (): PiModelConfig => ({ provider: 'openai', model_id: 'gpt-5.4', reasoning_effort: 'medium', temperature: 0.2, context_window: 128000, fallback_chain: [], updated_at: new Date().toISOString() });
const defaultJev = (): JevPolicy => ({ enabled: true, judge_model: 'openai/gpt-5.4', eval_model: 'openai/gpt-5.4', verifier_model: 'openai/gpt-5.4', intent_routing: true, prompt_hint_assist: true, completion_gate_verify: true, max_latency_ms: 1500 });
function piFor(control: ControlPlane, owner: string): PiModelConfig { let store = piStores.get(control); if (!store) { store = new Map(); piStores.set(control, store); } let value = store.get(owner); if (!value) { value = defaultPi(); store.set(owner, value); } return value; }
function jevFor(control: ControlPlane, owner: string): JevPolicy { let store = jevStores.get(control); if (!store) { store = new Map(); jevStores.set(control, store); } let value = store.get(owner); if (!value) { value = defaultJev(); store.set(owner, value); } return value; }
async function ensurePrefTable(control: ControlPlane, db: AssistantDb): Promise<void> {
  const existing = prefTables.get(control);
  if (existing) return existing;
  const creating = db.execute(sql`CREATE TABLE IF NOT EXISTS lares_owner_runtime_prefs (owner_ref TEXT NOT NULL, pref_kind TEXT NOT NULL, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (owner_ref, pref_kind))`).then(() => undefined);
  prefTables.set(control, creating);
  try { await creating; } catch (error) { prefTables.delete(control); throw error; }
}
export async function attachPiJevConfigDb(control: ControlPlane, db: AssistantDb): Promise<void> { prefDbs.set(control, db); await ensurePrefTable(control, db); }
async function readPref<T>(control: ControlPlane, owner: string, kind: 'pi' | 'jev', fallback: () => T): Promise<T> {
  const db = prefDbs.get(control);
  if (!db) return structuredClone(fallback());
  await ensurePrefTable(control, db);
  const rows = await db.execute(sql`SELECT payload_json FROM lares_owner_runtime_prefs WHERE owner_ref = ${owner} AND pref_kind = ${kind}`) as unknown as Array<{ payload_json?: unknown }>;
  const payload = rows[0]?.payload_json;
  if (typeof payload !== 'string') return structuredClone(fallback());
  try { return JSON.parse(payload) as T; } catch { return structuredClone(fallback()); }
}
async function savePref<T>(control: ControlPlane, owner: string, kind: 'pi' | 'jev', value: T): Promise<void> {
  const db = prefDbs.get(control);
  if (!db) return;
  await ensurePrefTable(control, db);
  const updatedAt = kind === 'pi' ? (value as PiModelConfig).updated_at : new Date().toISOString();
  await db.execute(sql`INSERT INTO lares_owner_runtime_prefs (owner_ref, pref_kind, payload_json, updated_at) VALUES (${owner}, ${kind}, ${JSON.stringify(value)}, ${updatedAt}) ON CONFLICT (owner_ref, pref_kind) DO UPDATE SET payload_json = EXCLUDED.payload_json, updated_at = EXCLUDED.updated_at`);
}
export async function getEffectivePiConfig(control: ControlPlane, owner: string): Promise<PiModelConfig> { return readPref(control, owner, 'pi', () => piFor(control, owner)); }
export async function evaluateTurnWithJev(control: ControlPlane, owner: string, input: string, role: string) {
  const policy = await readPref(control, owner, 'jev', () => jevFor(control, owner));
  return { ...evaluate(input, policy), role, enabled: policy.enabled, intent_routing: policy.intent_routing };
}
function bodyObject(value: unknown): Record<string, unknown> { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ControlPlaneApiError(400, 'invalid_argument', 'Expected a JSON object.'); return value as Record<string, unknown>; }
function stringField(value: unknown, field: string): string { const out = typeof value === 'string' ? value.trim() : ''; if (!out) throw new ControlPlaneApiError(400, 'invalid_argument', field + ' must be a non-empty string.'); return out; }
function validatePi(input: Record<string, unknown>, current: PiModelConfig): PiModelConfig {
  const next = { ...current };
  if ('provider' in input) next.provider = stringField(input.provider, 'provider');
  if ('model_id' in input) next.model_id = stringField(input.model_id, 'model_id');
  if ('reasoning_effort' in input) { if (!['low', 'medium', 'high', 'xhigh'].includes(String(input.reasoning_effort))) throw new ControlPlaneApiError(400, 'invalid_argument', 'reasoning_effort is invalid.'); next.reasoning_effort = input.reasoning_effort as PiModelConfig['reasoning_effort']; }
  if ('temperature' in input) { if (typeof input.temperature !== 'number' || !Number.isFinite(input.temperature) || input.temperature < 0 || input.temperature > 2) throw new ControlPlaneApiError(400, 'invalid_argument', 'temperature must be between 0 and 2.'); next.temperature = input.temperature; }
  if ('context_window' in input) { if (typeof input.context_window !== 'number' || !Number.isInteger(input.context_window) || input.context_window < 1) throw new ControlPlaneApiError(400, 'invalid_argument', 'context_window must be a positive integer.'); next.context_window = input.context_window; }
  if ('fallback_chain' in input) { if (!Array.isArray(input.fallback_chain) || input.fallback_chain.some((v) => typeof v !== 'string' || !v.trim())) throw new ControlPlaneApiError(400, 'invalid_argument', 'fallback_chain must contain non-empty strings.'); next.fallback_chain = input.fallback_chain.map((v) => (v as string).trim()); }
  next.updated_at = new Date().toISOString(); return next;
}
function validateJev(input: Record<string, unknown>, current: JevPolicy): JevPolicy {
  const next = { ...current };
  for (const field of ['enabled', 'intent_routing', 'prompt_hint_assist', 'completion_gate_verify'] as const) if (field in input) { if (typeof input[field] !== 'boolean') throw new ControlPlaneApiError(400, 'invalid_argument', field + ' must be boolean.'); next[field] = input[field] as boolean; }
  for (const field of ['judge_model', 'eval_model', 'verifier_model'] as const) if (field in input) next[field] = stringField(input[field], field);
  if ('max_latency_ms' in input) { if (typeof input.max_latency_ms !== 'number' || !Number.isInteger(input.max_latency_ms) || input.max_latency_ms < 1) throw new ControlPlaneApiError(400, 'invalid_argument', 'max_latency_ms must be a positive integer.'); next.max_latency_ms = input.max_latency_ms; }
  return next;
}
function evaluate(input: string, policy: JevPolicy) {
  const text = input.trim().toLowerCase();
  const approval = /\b(approve|approval|publish)\b/.test(text) || /(授权|发送|删除|付款|购买|发布)/.test(text);
  const tool = /\b(run|execute|search|open|send|create|delete)\b/.test(text) || /(调用|查询|打开|执行)/.test(text);
  const plan = /\b(plan|steps|roadmap)\b/.test(text) || /(方案|步骤|规划)/.test(text);
  const delegate = /\b(delegate|assign)\b/.test(text) || /(派给|委托|团队)/.test(text);
  const intent = approval ? 'approval_required' : delegate ? 'delegate' : plan ? 'plan' : tool ? 'tool_use' : 'direct';
  const risk_tier = approval ? 2 : tool || delegate ? 1 : 0;
  return { intent, confidence: text ? (approval || delegate || plan || tool ? 0.92 : 0.78) : 0, suggested_prompts: intent === 'direct' ? [] : ['Clarify the ' + intent.replace('_', ' ') + ' action and constraints.'], risk_tier, judge_model: policy.judge_model, latency_ms: 0 };
}
export function dispatchPiJevRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Response | undefined | Promise<Response | undefined> {
  if (url.pathname === '/v1/runtimes/pi/config') {
    if (request.method === 'GET') return getEffectivePiConfig(control, owner).then((value) => json(value, 200, { 'cache-control': 'no-store' }));
    if (request.method !== 'PUT') throw new ControlPlaneApiError(405, 'method_not_allowed', 'Unsupported Pi config method.');
    control.assertWritable();
    return request.json().then(async (raw) => { const next = validatePi(bodyObject(raw), await getEffectivePiConfig(control, owner)); piStores.get(control)?.set(owner, next); await savePref(control, owner, 'pi', next); return json(next, 200, { 'cache-control': 'no-store' }); }).catch((error) => { if (error instanceof ControlPlaneApiError) throw error; throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid JSON body.'); });
  }
  if (url.pathname === '/v1/kernel/jev-policy') {
    if (request.method === 'GET') return readPref(control, owner, 'jev', () => jevFor(control, owner)).then((value) => json(value, 200, { 'cache-control': 'no-store' }));
    if (request.method !== 'PUT') throw new ControlPlaneApiError(405, 'method_not_allowed', 'Unsupported JEV policy method.');
    control.assertWritable();
    return request.json().then(async (raw) => { const next = validateJev(bodyObject(raw), await readPref(control, owner, 'jev', () => jevFor(control, owner))); jevStores.get(control)?.set(owner, next); await savePref(control, owner, 'jev', next); return json(next, 200, { 'cache-control': 'no-store' }); }).catch((error) => { if (error instanceof ControlPlaneApiError) throw error; throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid JSON body.'); });
  }
  if (url.pathname === '/v1/kernel/jev/evaluate') {
    if (request.method !== 'POST') throw new ControlPlaneApiError(405, 'method_not_allowed', 'Unsupported JEV evaluation method.');
    return request.json().then(async (raw) => { const input = bodyObject(raw); const text = stringField(input.input, 'input'); if (input.mode !== undefined && !['intent', 'prompt_hint', 'verify'].includes(String(input.mode))) throw new ControlPlaneApiError(400, 'invalid_argument', 'mode is invalid.'); return json(await evaluateTurnWithJev(control, owner, text, String(input.mode ?? 'intent'))); }).catch((error) => { if (error instanceof ControlPlaneApiError) throw error; throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid JSON body.'); });
  }
  return undefined;
}
export { piFor, jevFor };
