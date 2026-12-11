import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { resolveActiveLlmConfig, resolveRouterLlmConfig } from './byok-store.js';
import { chatComplete, redact, type LlmConfig } from './llm.js';
import { stewardFor } from './service.js';

export type FormAssistKind = 'bot' | 'team' | 'fallback' | 'subscription' | 'budget';

export const FORM_ASSIST_KINDS = new Set<FormAssistKind>(['bot', 'team', 'fallback', 'subscription', 'budget']);

export interface FormAssistFieldOption {
  value: string | number | boolean;
  label: string;
}

export interface FormAssistFieldSchema {
  key: string;
  label?: string;
  type: 'string' | 'number' | 'boolean' | 'enum' | 'array' | 'object';
  required?: boolean;
  description?: string;
  options?: FormAssistFieldOption[];
  default?: unknown;
  min?: number;
  max?: number;
  placeholder?: string;
}

export interface FormAssistMissingQuestion {
  field: string;
  question: string;
  required: boolean;
  options?: FormAssistFieldOption[];
}

export interface FormAssistRequestInput {
  kind?: string;
  schema?: unknown;
  current?: Record<string, unknown>;
  prompt: string;
  context?: Record<string, unknown>;
}

export interface FormAssistResult {
  reply: string;
  patch: Record<string, unknown>;
  missing_questions: FormAssistMissingQuestion[];
  summary: string[];
  source: 'llm_router' | 'local_deterministic';
  model?: string;
}

const SECRET_VALUE_RE = /(?:sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|AKIA[0-9A-Z]{12,})/i;

function normalizeOptions(raw: unknown): FormAssistFieldOption[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: FormAssistFieldOption[] = [];
  for (const item of raw.slice(0, 32)) {
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      out.push({ value: item, label: String(item) });
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      const val = rec.value;
      if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
        const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : String(val);
        out.push({ value: val, label });
      }
    }
  }
  return out.length > 0 ? out : undefined;
}

function normalizeFieldType(raw: unknown, hasOptions: boolean): FormAssistFieldSchema['type'] {
  if (raw === 'string' || raw === 'number' || raw === 'boolean' || raw === 'enum' || raw === 'array' || raw === 'object') {
    return raw;
  }
  if (raw === 'integer') return 'number';
  if (raw === 'select' || raw === 'radio') return 'enum';
  if (raw === 'multiselect' || raw === 'tags') return 'array';
  return hasOptions ? 'enum' : 'string';
}

/**
 * Normalize dynamic form schema from:
 * - Array of field descriptors: `[{ key/name, label, type, required, options, ... }]`
 * - Wrapper object: `{ fields: [...] }`
 * - JSON Schema object: `{ type: 'object', properties: { ... }, required: [...] }`
 */
export function normalizeFormSchema(raw: unknown): FormAssistFieldSchema[] {
  if (!raw) return [];
  const fields: FormAssistFieldSchema[] = [];

  const pushDescriptor = (keyRaw: unknown, rec: Record<string, unknown>, requiredSet?: Set<string>) => {
    const key = typeof keyRaw === 'string' ? keyRaw.trim() : '';
    if (!key || key.length > 80 || !/^[A-Za-z0-9_.-]+$/.test(key)) return;
    const options = normalizeOptions(rec.options ?? rec.enum);
    const type = normalizeFieldType(rec.type, Boolean(options));
    const required = rec.required === true || Boolean(requiredSet?.has(key));
    fields.push({
      key,
      ...(typeof rec.label === 'string' && rec.label.trim()
        ? { label: rec.label.trim().slice(0, 80) }
        : typeof rec.title === 'string' && rec.title.trim()
          ? { label: rec.title.trim().slice(0, 80) }
          : {}),
      type,
      required,
      ...(typeof rec.description === 'string' && rec.description.trim()
        ? { description: rec.description.trim().slice(0, 200) }
        : {}),
      ...(options ? { options } : {}),
      ...('default' in rec ? { default: rec.default } : {}),
      ...(typeof rec.min === 'number' && Number.isFinite(rec.min)
        ? { min: rec.min }
        : typeof rec.minimum === 'number' && Number.isFinite(rec.minimum)
          ? { min: rec.minimum }
          : {}),
      ...(typeof rec.max === 'number' && Number.isFinite(rec.max)
        ? { max: rec.max }
        : typeof rec.maximum === 'number' && Number.isFinite(rec.maximum)
          ? { max: rec.maximum }
          : {}),
      ...(typeof rec.placeholder === 'string' && rec.placeholder.trim()
        ? { placeholder: rec.placeholder.trim().slice(0, 120) }
        : {}),
    });
  };

  if (Array.isArray(raw)) {
    for (const item of raw.slice(0, 64)) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      pushDescriptor(rec.key ?? rec.name ?? rec.id, rec);
    }
    return fields;
  }

  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.fields)) {
      return normalizeFormSchema(obj.fields);
    }
    if (obj.properties && typeof obj.properties === 'object' && !Array.isArray(obj.properties)) {
      const reqSet = new Set<string>(
        Array.isArray(obj.required) ? obj.required.filter((r): r is string => typeof r === 'string') : [],
      );
      for (const [k, v] of Object.entries(obj.properties as Record<string, unknown>).slice(0, 64)) {
        if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
        pushDescriptor(k, v as Record<string, unknown>, reqSet);
      }
      return fields;
    }
  }

  return fields;
}

function isEmptyFieldValue(val: unknown): boolean {
  if (val === undefined || val === null) return true;
  if (typeof val === 'string') return val.trim().length === 0;
  if (Array.isArray(val)) return val.length === 0;
  return false;
}

function computeMissingQuestions(
  schema: FormAssistFieldSchema[],
  current: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
  existingQuestions: FormAssistMissingQuestion[] = [],
): FormAssistMissingQuestion[] {
  const merged: Record<string, unknown> = { ...(current ?? {}), ...patch };
  const byField = new Map<string, FormAssistMissingQuestion>();

  for (const q of existingQuestions) {
    if (!q.field || !q.question.trim()) continue;
    if (!isEmptyFieldValue(merged[q.field])) continue;
    byField.set(q.field, q);
  }

  for (const field of schema) {
    if (!field.required) continue;
    if (!isEmptyFieldValue(merged[field.key])) continue;
    if (byField.has(field.key)) continue;
    const label = field.label ?? field.key;
    const desc = field.description ? `（${field.description}）` : '';
    const question = field.options?.length
      ? `请选择「${label}」${desc}：`
      : `请补充「${label}」${desc}。`;
    byField.set(field.key, {
      field: field.key,
      question,
      required: true,
      ...(field.options ? { options: field.options } : {}),
    });
  }

  return [...byField.values()];
}

function sanitizePatchValue(field: FormAssistFieldSchema | undefined, value: unknown): { ok: boolean; value: unknown } {
  if (typeof value === 'string' && SECRET_VALUE_RE.test(value)) {
    return { ok: false, value: undefined };
  }
  if (!field) return { ok: true, value };
  if (field.type === 'number') {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
    if (!Number.isFinite(n)) return { ok: false, value: undefined };
    const clamped = Math.min(field.max ?? Number.MAX_SAFE_INTEGER, Math.max(field.min ?? -Number.MAX_SAFE_INTEGER, n));
    return { ok: true, value: clamped };
  }
  if (field.type === 'boolean') {
    if (typeof value === 'boolean') return { ok: true, value };
    if (value === 'true' || value === '1') return { ok: true, value: true };
    if (value === 'false' || value === '0') return { ok: true, value: false };
    return { ok: false, value: undefined };
  }
  if (field.type === 'enum' && field.options?.length) {
    const direct = field.options.find((o) => o.value === value || String(o.value).toLowerCase() === String(value).toLowerCase() || o.label.toLowerCase() === String(value).toLowerCase());
    if (!direct) return { ok: false, value: undefined };
    return { ok: true, value: direct.value };
  }
  if (field.type === 'array') {
    if (!Array.isArray(value)) return { ok: false, value: undefined };
    return { ok: true, value: value.slice(0, 32) };
  }
  if (field.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, value: undefined };
    return { ok: true, value };
  }
  // string
  if (typeof value !== 'string') return { ok: true, value: String(value) };
  return { ok: true, value: redact(value).trim().slice(0, 2000) };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractLabeledValue(prompt: string, names: string[]): string | undefined {
  for (const name of names) {
    if (!name.trim()) continue;
    const re = new RegExp(`(?:${escapeRegExp(name.trim())})\\s*(?:[:：=]|设为|为|是)\\s*[「"'` + '`' + `]?([^「」"'` + '`' + `，,。;；\\n]{1,160})[」"'` + '`' + `]?`, 'i');
    const m = prompt.match(re);
    if (m?.[1]?.trim()) return m[1].trim();
  }
  return undefined;
}

function parseNumberToken(raw: string): number | undefined {
  const wan = raw.match(/(\d+(?:\.\d+)?)\s*万/);
  if (wan?.[1]) return Math.round(Number(wan[1]) * 10_000);
  const k = raw.match(/(\d+(?:\.\d+)?)\s*k\b/i);
  if (k?.[1]) return Math.round(Number(k[1]) * 1000);
  const n = raw.match(/-?\d+(?:\.\d+)?/);
  if (n?.[0]) return Number(n[0]);
  return undefined;
}

/** Deterministic offline parser for arbitrary dynamic form schemas. */
export function deterministicDynamicFormAssist(
  schema: FormAssistFieldSchema[],
  prompt: string,
  current?: Record<string, unknown>,
): FormAssistResult {
  const text = prompt.trim();
  const lower = text.toLowerCase();
  const patch: Record<string, unknown> = {};
  const summary: string[] = [];

  for (const field of schema) {
    const names = [field.label ?? '', field.key, field.key.replace(/_/g, ' ')].filter(Boolean);
    const label = field.label ?? field.key;

    if (field.type === 'enum' && field.options?.length) {
      const labeled = extractLabeledValue(text, names);
      let matched = labeled
        ? field.options.find(
            (o) =>
              String(o.value).toLowerCase() === labeled.toLowerCase() ||
              o.label.toLowerCase() === labeled.toLowerCase(),
          )
        : undefined;
      if (!matched) {
        matched = field.options.find((o) => {
          const v = String(o.value).toLowerCase();
          const l = o.label.toLowerCase();
          return (v.length >= 2 && lower.includes(v)) || (l.length >= 2 && lower.includes(l));
        });
      }
      if (matched) {
        patch[field.key] = matched.value;
        summary.push(`${label}设为「${matched.label}」`);
      }
      continue;
    }

    if (field.type === 'boolean') {
      const labeled = extractLabeledValue(text, names);
      if (labeled) {
        if (/^(?:true|yes|on|1|开启|启用|是|打开)$/i.test(labeled)) {
          patch[field.key] = true;
          summary.push(`开启${label}`);
          continue;
        }
        if (/^(?:false|no|off|0|关闭|禁用|否|取消)$/i.test(labeled)) {
          patch[field.key] = false;
          summary.push(`关闭${label}`);
          continue;
        }
      }
      const namePattern = names.map(escapeRegExp).join('|');
      if (namePattern) {
        if (new RegExp(`(?:关闭|禁用|不开启|取消|不要|false)\\s*(?:${namePattern})|(?:${namePattern})\\s*(?:关闭|禁用|否|false)`, 'i').test(text)) {
          patch[field.key] = false;
          summary.push(`关闭${label}`);
        } else if (new RegExp(`(?:开启|启用|打开|自动|true)\\s*(?:${namePattern})|(?:${namePattern})\\s*(?:开启|启用|是|true)`, 'i').test(text)) {
          patch[field.key] = true;
          summary.push(`开启${label}`);
        }
      }
      continue;
    }

    if (field.type === 'number') {
      const labeled = extractLabeledValue(text, names);
      let parsedNum = labeled ? parseNumberToken(labeled) : undefined;
      if (parsedNum === undefined) {
        for (const n of names) {
          const nearRe = new RegExp(`(?:${escapeRegExp(n)})\\D{0,8}(\\d+(?:\\.\\d+)?\\s*(?:万|k)?)|(\\d+(?:\\.\\d+)?\\s*(?:万|k)?)\\s*(?:${escapeRegExp(n)})`, 'i');
          const m = text.match(nearRe);
          const candidate = m?.[1] ?? m?.[2];
          if (candidate) {
            parsedNum = parseNumberToken(candidate);
            if (parsedNum !== undefined) break;
          }
        }
      }
      if (parsedNum !== undefined && Number.isFinite(parsedNum)) {
        const clamped = Math.min(field.max ?? Number.MAX_SAFE_INTEGER, Math.max(field.min ?? -Number.MAX_SAFE_INTEGER, parsedNum));
        patch[field.key] = clamped;
        summary.push(`${label}设为 ${clamped}`);
      }
      continue;
    }

    if (field.type === 'array') {
      const picked: Array<string | number | boolean> = [];
      if (field.options?.length) {
        for (const opt of field.options) {
          const v = String(opt.value).toLowerCase();
          const l = opt.label.toLowerCase();
          if ((v.length >= 2 && lower.includes(v)) || (l.length >= 2 && lower.includes(l))) {
            picked.push(opt.value);
          }
        }
      }
      if (picked.length === 0) {
        const labeled = extractLabeledValue(text, names);
        if (labeled) {
          const items = labeled
            .split(/[、,，/]/)
            .map((s) => s.trim())
            .filter(Boolean);
          picked.push(...items);
        }
      }
      if (picked.length > 0) {
        patch[field.key] = [...new Set(picked)];
        summary.push(`${label}设为 [${picked.join(', ')}]`);
      }
      continue;
    }

    if (field.type === 'string') {
      const labeled = extractLabeledValue(text, names);
      if (labeled && !SECRET_VALUE_RE.test(labeled)) {
        patch[field.key] = labeled;
        summary.push(`${label}设为「${labeled}」`);
        continue;
      }
      if (/^(?:name|display_name|title)$/i.test(field.key)) {
        const m = text.match(/(?:叫|名为|命名为|名称为|标题为)[「"'`]?([^「」"'`，,。\n]{1,60})[」"'`]?/i);
        if (m?.[1]?.trim() && !SECRET_VALUE_RE.test(m[1])) {
          patch[field.key] = m[1].trim();
          summary.push(`${label}设为「${m[1].trim()}」`);
        }
      }
    }
  }

  // If no field matched at all, map prompt to a description/summary-like field if present
  if (Object.keys(patch).length === 0) {
    const descField = schema.find(
      (f) => f.type === 'string' && /(?:desc|summary|purpose|note|prompt|bio|content)/i.test(f.key),
    );
    if (descField && !SECRET_VALUE_RE.test(text)) {
      patch[descField.key] = text.slice(0, 200);
      summary.push(`同步${descField.label ?? descField.key}`);
    }
  }

  const missingQuestions = computeMissingQuestions(schema, current, patch);
  const reply =
    summary.length > 0
      ? missingQuestions.length > 0
        ? `已根据你的描述生成表单建议（${summary.join('；')}），另外还有 ${missingQuestions.length} 项必填信息待补充。`
        : `已根据你的描述生成表单建议：${summary.join('；')}。`
      : missingQuestions.length > 0
        ? `尚未从描述中提取到明确字段值，请先补充以下 ${missingQuestions.length} 项必填信息。`
        : '已记录你的描述，可继续补充更具体的字段要求。';

  return {
    reply,
    patch,
    missing_questions: missingQuestions,
    summary,
    source: 'local_deterministic',
  };
}

/** Deterministic offline parser for legacy preset form kinds (bot / team / fallback / subscription / budget). */
export function deterministicKindFormAssist(
  kind: FormAssistKind,
  prompt: string,
  current?: Record<string, unknown>,
  schema: FormAssistFieldSchema[] = [],
): FormAssistResult {
  const text = prompt.trim();
  const lower = text.toLowerCase();
  const patch: Record<string, unknown> = {};
  const summary: string[] = [];

  if (kind === 'bot') {
    const nameMatch = text.match(/(?:叫|名为|命名为|名称为|name[:：\s]*)[「"'`]?([^「」"'`，。\n]{1,40})[」"'`]?/i);
    if (nameMatch?.[1]?.trim()) {
      patch.display_name = nameMatch[1].trim();
      summary.push(`名称设为「${patch.display_name}」`);
    }
    if (/总管|秘书|统筹|chief/i.test(text)) { patch.job = 'chief_of_staff'; summary.push('职责设为总管 (chief_of_staff)'); }
    else if (/研究|调研|分析|research/i.test(text)) { patch.job = 'research'; summary.push('职责设为研究 (research)'); }
    else if (/归档|记忆|知识|archivist/i.test(text)) { patch.job = 'archivist'; summary.push('职责设为归档 (archivist)'); }
    else if (/收件箱|邮件|inbox/i.test(text)) { patch.job = 'inbox'; summary.push('职责设为收件箱 (inbox)'); }
    else if (/报销|费用|财务|expense/i.test(text)) { patch.job = 'expenses'; summary.push('职责设为报销 (expenses)'); }
    else if (/日程|排班|排期|scheduler/i.test(text)) { patch.job = 'scheduler'; summary.push('职责设为日程 (scheduler)'); }

    if (/深度|推理|架构|复杂|deep|reasoning|opus|o3/i.test(text)) {
      patch.model_tier = 'deep_reasoning';
      summary.push('模型档位设为 deep_reasoning');
    } else if (/轻量|快速|日常|省钱|fast|daily|mini/i.test(text)) {
      patch.model_tier = 'fast_daily';
      summary.push('模型档位设为 fast_daily');
    } else if (/路由|router/i.test(text)) {
      patch.model_tier = 'router_chat';
      summary.push('模型档位设为 router_chat');
    } else if (/均衡|标准|主力|balanced/i.test(text)) {
      patch.model_tier = 'balanced_work';
      summary.push('模型档位设为 balanced_work');
    }

    if (/codex/i.test(lower)) { patch.runtime_ref = 'rt_codex'; summary.push('运行时设为 rt_codex'); }
    else if (/claude/i.test(lower)) { patch.runtime_ref = 'rt_claude_code'; summary.push('运行时设为 rt_claude_code'); }
    else if (/gemini/i.test(lower)) { patch.runtime_ref = 'rt_gemini'; summary.push('运行时设为 rt_gemini'); }
    else if (/opencode/i.test(lower)) { patch.runtime_ref = 'rt_opencode'; summary.push('运行时设为 rt_opencode'); }
    else if (/herdr/i.test(lower)) { patch.runtime_ref = 'rt_herdr_core'; summary.push('运行时设为 rt_herdr_core'); }
    else if (/原生|native|pa_native/i.test(lower)) { patch.runtime_ref = 'rt_pa_native'; summary.push('运行时设为 rt_pa_native'); }

    if (/负责|专精|用于|职责/.test(text) && !patch.role_summary) {
      patch.role_summary = text.slice(0, 160);
      summary.push('更新角色描述');
    }
    if (Object.keys(patch).length === 0) {
      patch.role_summary = text.slice(0, 160);
      if (!current?.model_tier) patch.model_tier = 'balanced_work';
      summary.push('根据描述补全角色职责与默认均衡模型档位');
    }
  } else if (kind === 'team') {
    const nameMatch = text.match(/(?:叫|名为|命名为|队名[:：\s]*)[「"'`]?([^「」"'`，。\n]{1,40})[」"'`]?/i);
    if (nameMatch?.[1]?.trim()) {
      patch.display_name = nameMatch[1].trim();
      summary.push(`编队名称设为「${patch.display_name}」`);
    }
    if (/并行|并发|同时|parallel/i.test(text)) {
      patch.collaboration_mode = 'parallel';
      summary.push('协作模式设为 parallel');
    } else if (/评审|审核|闭环|review/i.test(text)) {
      patch.collaboration_mode = 'review_loop';
      summary.push('协作模式设为 review_loop');
    } else if (/串行|顺序|依次|sequential/i.test(text)) {
      patch.collaboration_mode = 'sequential';
      summary.push('协作模式设为 sequential');
    }
    const concMatch = text.match(/(\d+)\s*(?:并发|个并行|concurrent)/i);
    const budgetMatch = text.match(/预算\s*(\d+)|(\d+)\s*(?:预算|budget|units?)/i);
    const policy: Record<string, unknown> = {};
    if (concMatch?.[1]) {
      policy.max_concurrent_runs = Math.min(16, Math.max(1, Number(concMatch[1])));
      summary.push(`最大并发设为 ${policy.max_concurrent_runs}`);
    }
    const bVal = budgetMatch?.[1] ?? budgetMatch?.[2];
    if (bVal) {
      policy.budget_units = Math.min(10000, Math.max(1, Number(bVal)));
      summary.push(`编队预算设为 ${policy.budget_units}`);
    }
    if (Object.keys(policy).length > 0) patch.policy = policy;
    patch.purpose = text.slice(0, 200);
    summary.push('同步编队目标说明');
  } else if (kind === 'fallback') {
    const onError: string[] = [];
    if (/429|限流|rate[_\s-]?limit/i.test(text)) onError.push('rate_limit');
    if (/超时|timeout/i.test(text)) onError.push('timeout');
    if (/401|403|鉴权|密钥|auth/i.test(text)) onError.push('auth');
    if (/不可用|500|502|503|故障|挂了|unavailable/i.test(text)) onError.push('unavailable');
    if (onError.length === 0) onError.push('rate_limit', 'timeout', 'unavailable');

    const steps: Array<Record<string, unknown>> = [];
    for (const pid of ['deepseek', 'anthropic', 'openai', 'google', 'openrouter', 'ollama']) {
      if (lower.includes(pid)) {
        steps.push({ kind: 'model', provider_id: pid, model_tier: /fast|轻量|快速/i.test(text) ? 'fast_daily' : 'balanced_work', on_error: onError });
      }
    }
    if (/fast_daily|快速|轻量|降级到快|备用模型/i.test(text) && steps.length === 0) {
      steps.push({ kind: 'model', model_tier: 'fast_daily', on_error: onError });
    }
    if (/rt_pa_native|原生内核|pa_native/i.test(lower)) {
      steps.push({ kind: 'runtime', runtime_ref: 'rt_pa_native', on_error: ['unavailable'] });
    } else if (/rt_codex|codex/i.test(lower)) {
      steps.push({ kind: 'runtime', runtime_ref: 'rt_codex', on_error: ['unavailable'] });
    }
    if (steps.length === 0) {
      steps.push({ kind: 'model', model_tier: 'fast_daily', on_error: onError });
    }
    patch.fallback_chain = steps;
    const hopsMatch = text.match(/(\d+)\s*(?:跳|次|hops?)/i);
    patch.fallback_policy = {
      max_hops: hopsMatch?.[1] ? Math.min(10, Math.max(1, Number(hopsMatch[1]))) : Math.min(3, Math.max(1, steps.length)),
      fail_closed_on_exhausted: !/允许伪造|fake/i.test(text),
      notify_in_chat: !/静默|不通知|silent/i.test(text),
    };
    summary.push(`生成 ${steps.length} 步降级链（触发条件：${onError.join(', ')}）`);
    summary.push(`最大跳数 ${(patch.fallback_policy as { max_hops: number }).max_hops}，耗尽后 fail-closed`);
  } else if (kind === 'subscription') {
    const amountMatch = text.match(/(?:¥|￥|\$|rmb|usd)?\s*(\d+(?:\.\d{1,2})?)\s*(?:元|块|美元|usd|cny|\/月|每月|\/年|每年)?/i);
    if (amountMatch?.[1]) {
      const amount = Number(amountMatch[1]);
      patch.monthly_cost = /年|yearly|annual/i.test(text) ? Math.round((amount / 12) * 100) / 100 : amount;
      summary.push(`月度费用设为 ${patch.monthly_cost}`);
    }
    patch.currency = /\$|usd|美元/i.test(text) ? 'USD' : 'CNY';
    patch.billing_cycle = /年|yearly|annual/i.test(text) ? 'yearly' : 'monthly';
    patch.auto_renew = !/不自动|手动续费|cancel|关闭自动/i.test(text);
    const nameMatch = text.match(/(?:订阅|开通|续费|服务)[:：\s]*([A-Za-z0-9\u4e00-\u9fa5 ._-]{2,40})/i);
    if (nameMatch?.[1]?.trim()) {
      patch.name = nameMatch[1].trim();
      summary.push(`订阅名称「${patch.name}」`);
    }
    summary.push(`计费周期 ${patch.billing_cycle}（${patch.currency}）`);
  } else if (kind === 'budget') {
    const wanMatch = text.match(/(\d+(?:\.\d+)?)\s*万/);
    const kMatch = text.match(/(\d+(?:\.\d+)?)\s*k\b/i);
    const rawNumMatch = text.match(/(\d{3,7})/);
    const tokens = wanMatch?.[1]
      ? Math.round(Number(wanMatch[1]) * 10_000)
      : kMatch?.[1]
        ? Math.round(Number(kMatch[1]) * 1000)
        : rawNumMatch?.[1]
          ? Number(rawNumMatch[1])
          : 50_000;
    const bounded = Math.min(5_000_000, Math.max(0, tokens));
    patch.daily_token_budget = bounded;
    patch.tokens_per_day = bounded;
    summary.push(`每日 Token 上限设为 ${bounded.toLocaleString('en-US')}`);
    const runsMatch = text.match(/(\d+)\s*(?:次运行|runs?)/i);
    if (runsMatch?.[1]) {
      patch.runs_per_day = Math.max(1, Math.min(1000, Number(runsMatch[1])));
      summary.push(`每日运行次数上限设为 ${patch.runs_per_day}`);
    }
    if (/暂停|拦截|pause|stop/i.test(text)) {
      patch.over_budget_policy = 'pause';
      summary.push('超额策略：暂停并拦截新派发');
    } else if (/降级|省钱|downgrade/i.test(text)) {
      patch.over_budget_policy = 'downgrade';
      summary.push('超额策略：降级至轻量模型');
    }
  }

  // Merge any extra schema fields if caller passed both kind and schema
  if (schema.length > 0) {
    const dynamicRes = deterministicDynamicFormAssist(schema, text, { ...(current ?? {}), ...patch });
    for (const [k, v] of Object.entries(dynamicRes.patch)) {
      if (!(k in patch)) patch[k] = v;
    }
    for (const s of dynamicRes.summary) {
      if (!summary.includes(s)) summary.push(s);
    }
  }

  const missingQuestions = computeMissingQuestions(schema, current, patch);

  return {
    reply: `已根据你的描述生成 ${kind} 配置建议：${summary.join('；')}。`,
    patch,
    missing_questions: missingQuestions,
    summary,
    source: 'local_deterministic',
  };
}

function parseFormAssistJsonFromLlm(
  rawText: string,
  schema: FormAssistFieldSchema[],
  current?: Record<string, unknown>,
): Omit<FormAssistResult, 'source' | 'model'> | null {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (typeof parsed.reply !== 'string' || !parsed.reply.trim()) return null;
    if (!parsed.patch || typeof parsed.patch !== 'object' || Array.isArray(parsed.patch)) return null;

    const schemaMap = new Map(schema.map((f) => [f.key, f]));
    const cleanPatch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(parsed.patch as Record<string, unknown>)) {
      if (schema.length > 0 && !schemaMap.has(k)) continue;
      const sanitized = sanitizePatchValue(schemaMap.get(k), v);
      if (sanitized.ok) cleanPatch[k] = sanitized.value;
    }

    const summary = Array.isArray(parsed.summary)
      ? parsed.summary.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 12)
      : [];

    const llmQuestions: FormAssistMissingQuestion[] = [];
    if (Array.isArray(parsed.missing_questions)) {
      for (const item of parsed.missing_questions.slice(0, 12)) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const q = item as Record<string, unknown>;
        const field = typeof q.field === 'string' ? q.field.trim() : '';
        const question = typeof q.question === 'string' ? q.question.trim() : '';
        if (!field || !question) continue;
        const fieldSpec = schemaMap.get(field);
        const options = normalizeOptions(q.options) ?? fieldSpec?.options;
        llmQuestions.push({
          field,
          question: redact(question).slice(0, 240),
          required: q.required !== false,
          ...(options ? { options } : {}),
        });
      }
    }

    const missingQuestions = computeMissingQuestions(schema, current, cleanPatch, llmQuestions);

    return {
      reply: redact(parsed.reply).trim().slice(0, 1000),
      patch: cleanPatch,
      missing_questions: missingQuestions,
      summary,
    };
  } catch {
    return null;
  }
}

async function resolveFormAssistLlmConfig(
  owner: string,
  control: ControlPlane,
  skipOllamaProbe: boolean,
): Promise<LlmConfig | null> {
  if (control.store.killSwitches.runtime) return null;
  const routerCfg = await resolveRouterLlmConfig(owner, { skipOllamaProbe });
  if (routerCfg) {
    return {
      base_url: routerCfg.base_url,
      api_key: routerCfg.api_key,
      model: routerCfg.model,
      protocol: routerCfg.protocol,
    };
  }
  const activeCfg = await resolveActiveLlmConfig(owner, 'fast_daily', { skipOllamaProbe });
  if (activeCfg) {
    return {
      base_url: activeCfg.base_url,
      api_key: activeCfg.api_key,
      model: activeCfg.model,
      protocol: activeCfg.protocol,
    };
  }
  return null;
}

/**
 * Dynamic schema-aware form assistant:
 * 1. Validates lock-screen (423 fail-closed), prompt, and schema/kind.
 * 2. Routes to currently available LLM gateway/runtime first.
 * 3. Falls back deterministically offline, always returning `{ reply, patch, missing_questions, summary, source }`.
 */
export async function runStewardFormAssist(
  owner: string,
  control: ControlPlane,
  rawInput: Record<string, unknown>,
): Promise<FormAssistResult> {
  if (control.store.deviceLocked.get(owner)) {
    throw new ControlPlaneApiError(
      423,
      'device_locked',
      'Device is locked; unlock before using steward form assist.',
      false,
      'unlock_device',
    );
  }

  const schema = normalizeFormSchema(rawInput.schema);
  const rawKind = typeof rawInput.kind === 'string' ? rawInput.kind.trim() : '';
  const kind = FORM_ASSIST_KINDS.has(rawKind as FormAssistKind) ? (rawKind as FormAssistKind) : undefined;

  if (!kind && schema.length === 0) {
    throw new ControlPlaneApiError(
      400,
      'invalid_argument',
      'Either a non-empty schema or kind (bot, team, fallback, subscription, budget) is required.',
    );
  }

  const prompt = typeof rawInput.prompt === 'string' ? rawInput.prompt.trim() : '';
  if (!prompt || prompt.length > 4000) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'prompt is required (1-4000 characters).');
  }

  const current =
    rawInput.current && typeof rawInput.current === 'object' && !Array.isArray(rawInput.current)
      ? (rawInput.current as Record<string, unknown>)
      : undefined;
  const context =
    rawInput.context && typeof rawInput.context === 'object' && !Array.isArray(rawInput.context)
      ? (rawInput.context as Record<string, unknown>)
      : undefined;

  const svc = stewardFor(control);
  const skipOllamaProbe = Boolean(svc.fetchImpl) || process.env.LARES_SKIP_OLLAMA_PROBE === '1';
  const llmCfg = await resolveFormAssistLlmConfig(owner, control, skipOllamaProbe);

  if (llmCfg) {
    const out = await chatComplete(
      llmCfg,
      [
        {
          role: 'system',
          content:
            '你是 Lares 动态表单配置助理。只输出严格 JSON 对象：{"reply": string, "patch": object, "missing_questions": [{"field": string, "question": string, "required": boolean, "options"?: [{"value": string, "label": string}]}], "summary": string[]}。严格遵循传入 schema 字段与类型，不要编造凭据或密钥，不要输出额外解释文字。',
        },
        {
          role: 'user',
          content: JSON.stringify({
            ...(kind ? { kind } : {}),
            ...(schema.length > 0 ? { schema } : {}),
            prompt,
            ...(current ? { current } : {}),
            ...(context ? { context } : {}),
          }),
        },
      ],
      { max_tokens: 700, timeout_ms: 15_000, ...(svc.fetchImpl ? { fetchImpl: svc.fetchImpl } : {}) },
    );
    if (out.kind === 'ok') {
      const parsed = parseFormAssistJsonFromLlm(out.text, schema, current);
      if (parsed) {
        return {
          ...parsed,
          source: 'llm_router',
          model: llmCfg.model,
        };
      }
    }
  }

  if (kind) {
    return deterministicKindFormAssist(kind, prompt, current, schema);
  }
  return deterministicDynamicFormAssist(schema, prompt, current);
}
