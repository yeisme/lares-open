import { stripSecrets, stripSecretText } from '../import/secrets.js'
import { sanitizeExportText } from '../packs/service.js'
import { redactPaths } from '../plans/step-driver.js'
import { isSensitivePath, getNativeToolSpec } from '../runtime/native-tools.js'
import { runtimeToolRiskTier } from '../runtime/approval-bridge.js'
import { HOOK_STAGES } from '../../../packages/contracts/src/agent-events.js'
import type { HookContext } from './types.js'
import { HookRegistry } from './registry.js'

const limit = 16 * 1024
const sensitive = /(?:^|[\\/\s'"=])(?:\.ssh(?:$|[\\/\s'"])|\.env[^\\/\s'"]*|[^\\/\s'"]+\.(?:pem|key)(?:$|[\s'"/\\]))/i
function hasSensitivePath(value: unknown): boolean {
  if (typeof value === 'string') return isSensitivePath(value).blocked || sensitive.test(value)
  return !!value && typeof value === 'object' && Object.entries(value).some(([k, v]) => sensitive.test(k) || hasSensitivePath(v))
}
function text(value: string): string {
  const cleaned = redactPaths(stripSecretText(value).text)
    .replace(/\b(?:authorization|cookie|set-cookie)\s*:\s*[^\r\n]+/gi, '[redacted]')
    .replace(/\b(?:api[_-]?key|(?:access[_-]?|auth[_-]?|refresh[_-]?)?token|secret|password)\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&]+)/gi, '[redacted]')
    .replace(/(?:^|(?<=[\s"'(=]))(?:~?\/|[A-Z]:[\\/])[^\s"')]+/gi, '<path>')
    .replace(/(?:[^\s'"()]*[\\/])?(?:\.ssh[\\/][^\s'"]+|\.env[\w.-]*|[\w.-]+\.(?:pem|key))\b/gi, '<path>')
  return sanitizeExportText(cleaned)
}
function scrub(value: unknown): unknown {
  if (typeof value === 'string') return text(value)
  if (Array.isArray(value)) return value.map(scrub)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [text(k), scrub(v)]))
  return value
}
export function redactOutput(output: unknown): unknown {
  if (typeof output === 'string' && ['{', '['].includes(output.trimStart().charAt(0))) {
    try { return JSON.stringify(scrub(stripSecrets(JSON.parse(output)).clean)) } catch { /* ordinary text */ }
  }
  return scrub(stripSecrets(output).clean)
}
export function registerBuiltinHooks(registry: HookRegistry, putOutput: (ctx: HookContext, output: unknown) => Promise<string>) {
  for (const stage of HOOK_STAGES) {
    if (stage === 'PreToolCall') {
      registry.register(stage, 'tool_guard', ctx => {
        if (hasSensitivePath(ctx.args)) return { decision: 'block', reason: 'sensitive_path' }
        if (!ctx.tool) return { decision: 'block', reason: 'missing_tool' }
        const tier = Math.max(ctx.risk_tier ?? 0, ctx.tool === 'wake_bot' || ctx.tool === 'create_task' ? 1 : getNativeToolSpec(ctx.tool)?.tier ?? runtimeToolRiskTier(ctx.tool))
        if (tier >= 3) return { decision: 'block', reason: 'tier3_disabled' }
        if (tier === 2 && !ctx.approved) return { decision: 'approval_required', reason: 'tier2' }
        return { decision: 'continue', reason: 'allowed' }
      })
    } else if (stage === 'PostToolCall') {
      registry.register(stage, 'sanitize_output', async ctx => {
        const output = redactOutput(ctx.output)
        const rawBytes = Buffer.byteLength(typeof ctx.output === 'string' ? ctx.output : JSON.stringify(ctx.output) ?? '')
        const bytes = Buffer.byteLength(typeof output === 'string' ? output : JSON.stringify(output) ?? '')
        if (Math.max(rawBytes, bytes) <= limit) return { decision: 'continue', reason: 'sanitized', output }
        const output_ref = await putOutput(ctx, output)
        return { decision: 'continue', reason: 'output_truncated', output: { output_ref, size_bytes: bytes, truncated: true }, output_ref }
      })
    } else registry.register(stage, 'lifecycle', () => ({ decision: 'continue', reason: 'observed' }))
  }
}
