import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { byokStore, isByokProviderId, resolveActiveLlmConfig, type ActiveLlmSource } from './byok-store.js';
import { chatComplete } from './llm.js';
import { stewardFor } from './service.js';

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'access-control-allow-origin': '*' } });

/** BYOK 多模型提供商路由（owner-scoped）：列表、保存（密钥掩码不出明文）、实时连通性测试。 */
export async function dispatchByokRoutes(
  request: Request,
  url: URL,
  owner: string,
  control: ControlPlane,
): Promise<Response | undefined> {
  const p = url.pathname;
  if (p !== '/v1/byok/providers' && !p.startsWith('/v1/byok/providers/')) return undefined;
  const m = request.method;
  if (m === 'OPTIONS') return undefined;

  if (m === 'GET' && p === '/v1/byok/providers') {
    const items = byokStore.list(owner);
    const active = await resolveActiveLlmConfig(owner, 'balanced_work', {
      skipOllamaProbe: process.env.LARES_SKIP_OLLAMA_PROBE === '1',
    });
    const activeSource: ActiveLlmSource = active?.source ?? 'none';
    return json({ items, total: items.length, active_source: activeSource });
  }

  const testMatch = p.match(/^\/v1\/byok\/providers\/([^/]+)\/test$/);
  if (m === 'POST' && testMatch) {
    const providerId = decodeURIComponent(testMatch[1]!);
    if (!isByokProviderId(providerId)) {
      throw new ControlPlaneApiError(404, 'not_found', `Unknown BYOK provider: ${providerId}`);
    }
    const cfg = byokStore.resolveProviderForTest(owner, providerId, 'fast_daily');
    if (!cfg) {
      return json({
        ok: false,
        status: 'failed' as const,
        latency_ms: 0,
        model: byokStore.get(owner, providerId).model,
        error: 'Provider is missing base_url, model, or api_key.',
      });
    }
    const started = Date.now();
    const svc = stewardFor(control);
    const out = await chatComplete(
      cfg,
      [{ role: 'user', content: 'Reply with OK.' }],
      { max_tokens: 16, timeout_ms: 15_000, ...(svc.fetchImpl ? { fetchImpl: svc.fetchImpl } : {}) },
    );
    if (out.kind === 'ok') {
      return json({
        ok: true,
        status: 'ok' as const,
        latency_ms: out.latency_ms,
        model: cfg.model,
        reply_preview: out.text.slice(0, 80),
      });
    }
    return json({
      ok: false,
      status: out.kind,
      latency_ms: Date.now() - started,
      model: cfg.model,
      error: out.message,
    });
  }

  const putMatch = p.match(/^\/v1\/byok\/providers\/([^/]+)$/);
  if (m === 'PUT' && putMatch) {
    control.assertWritable();
    const providerId = decodeURIComponent(putMatch[1]!);
    const raw: unknown = await request.json().catch(() => ({}));
    const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const view = byokStore.upsert(owner, providerId, input);
    await byokStore.settle();
    return json(view);
  }

  throw new ControlPlaneApiError(404, 'not_found', 'Unknown BYOK route.');
}

/** 管家路由（owner 已由调用方解析）：设置、测试连接、晨报。密钥只进不出。 */
export async function dispatchStewardRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  const p = url.pathname;
  if (p !== '/v1/steward' && !p.startsWith('/v1/steward/')) return undefined;
  const m = request.method;
  const svc = stewardFor(control);
  const body = async (): Promise<Record<string, unknown>> => {
    const v: unknown = await request.json().catch(() => ({}));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  };
  const locked = () => control.store.deviceLocked.get(owner) ?? false;
  const redactBrief = (brief: NonNullable<ReturnType<typeof svc.briefs>[number]>) => ({
    ...brief,
    text: '',
    facts: {
      ...brief.facts,
      overdue: brief.facts.overdue.map(({ todo_ref }) => ({ todo_ref, title: '', due_at: '' })),
      due_today: brief.facts.due_today.map(({ todo_ref }) => ({ todo_ref, title: '', due_at: '' })),
      high_priority: brief.facts.high_priority.map(({ todo_ref }) => ({ todo_ref, title: '' })),
    },
    redacted_preview: '已保护（锁屏）',
  });
  const projectBrief = (brief: NonNullable<ReturnType<typeof svc.briefs>[number]>) => locked() ? redactBrief(brief) : brief;
  const overview = () => {
    const latest = svc.briefs(owner, 1)[0];
    const probe = svc.readinessProbe(owner);
    return {
      schema: 'lares.steward.v1',
      settings: svc.settings(owner),
      steward_bot_ref: svc.stewardBotRef(owner) ?? null,
      spend_today: svc.spend(owner),
      latest_brief: latest ? projectBrief(latest) : null,
      ...probe,
      device_locked: locked(),
    };
  };

  if (m === 'GET' && p === '/v1/steward') {
    return json(overview());
  }

  if (m === 'PUT' && p === '/v1/steward/settings') {
    const input = await body();
    const ifMatch = request.headers.get('if-match')?.replace(/"/g, '');
    const rev = typeof input.expected_revision === 'number' ? input.expected_revision : ifMatch !== undefined && ifMatch !== '' ? Number(ifMatch) : undefined;
    const { expected_revision: _r, ...patch } = input;
    svc.updateSettings(owner, patch, rev);
    await svc.store.settle();
    return json(overview());
  }

  if (m === 'PUT' && p === '/v1/steward/bot') {
    const input = await body();
    const ref = input.bot_ref;
    if (ref !== null && typeof ref !== 'string') throw new ControlPlaneApiError(400, 'invalid_argument', 'bot_ref must be a bot ref or null.');
    control.assertWritable();
    svc.setStewardBot(owner, ref);
    if (ref === null) svc.ensureStewardBot(owner);
    await svc.store.settle();
    return json(overview());
  }

  if (m === 'POST' && p === '/v1/steward/test') {
    const result = await svc.testConnection(owner);
    await svc.store.settle();
    return json({ ...result, spend_today: svc.spend(owner), ...svc.readinessProbe(owner) });
  }

  if (m === 'POST' && p === '/v1/steward/brief') {
    if (locked()) throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before generating a brief.', false, 'unlock_device');
    const key = request.headers.get('idempotency-key');
    if (!key) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Generating a brief requires an Idempotency-Key.');
    const scope = `${owner}:steward:brief:${key}`;
    const prior = control.store.mutationIdempotency.get(scope);
    if (prior) {
      const brief = svc.briefs(owner, 30).find((b) => b.brief_ref === prior.result);
      if (brief) return json({ replayed: true, brief: projectBrief(brief), ...overview() });
    }
    const brief = await svc.generateBrief(owner, 'manual');
    control.store.mutationIdempotency.set(scope, { digest: 'steward-brief', result: brief.brief_ref });
    await svc.store.settle();
    // 锁屏可能在模型调用期间发生变化：响应对 brief 统一投影，避免锁后明文回传。
    return json({ replayed: false, brief: projectBrief(brief), ...overview() }, 201);
  }

  if (m === 'GET' && p === '/v1/steward/briefs') {
    const limit = Number(url.searchParams.get('limit') ?? 7);
    return json({ briefs: svc.briefs(owner, Number.isFinite(limit) ? limit : 7).map(projectBrief) });
  }

  if (m === 'GET' && p === '/v1/steward/acceptance') {
    const days = Number(url.searchParams.get('days') ?? 7);
    return json(svc.acceptance(owner, Number.isFinite(days) ? days : 7));
  }

  if (m === 'OPTIONS') return undefined;
  throw new ControlPlaneApiError(404, 'not_found', 'Unknown steward route.');
}
