import { z } from 'zod'
import { isoDateTimeSchema } from './assets-hub'

const name = z.string().trim().min(1)
export const piRuntimeConfigSchema = z.object({
  provider: name,
  model_id: name,
  reasoning_effort: z.enum(['low', 'medium', 'high', 'xhigh']),
  temperature: z.number().min(0).max(2),
  context_window: z.number().int().positive(),
  fallback_chain: z.array(name),
  updated_at: isoDateTimeSchema,
})
export type PiRuntimeConfig = z.infer<typeof piRuntimeConfigSchema>
export type PiRuntimeConfigPatch = Partial<Omit<PiRuntimeConfig, 'updated_at'>>

export const jevPolicySchema = z.object({
  enabled: z.boolean(),
  judge_model: name,
  eval_model: name,
  verifier_model: name,
  intent_routing: z.boolean(),
  prompt_hint_assist: z.boolean(),
  completion_gate_verify: z.boolean(),
  max_latency_ms: z.number().int().positive(),
})
export type JevPolicy = z.infer<typeof jevPolicySchema>

const acpState = z.enum(['logged_in', 'needs_login', 'not_installed', 'unknown'])
const acpLoginFields = {
  runtime_ref: name, auth_state: acpState, login_status: acpState, login_command: name,
}
export const acpAuthStatusItemSchema = z.object({
  ...acpLoginFields, installed: z.boolean(), display_name: name, checked_at: isoDateTimeSchema,
})
export type AcpAuthStatusItem = z.infer<typeof acpAuthStatusItemSchema>
export const acpAuthStatusSchema = z.object({ items: z.array(acpAuthStatusItemSchema) })
export const acpLoginGuideSchema = z.object({
  ...acpLoginFields, ok: z.literal(true), instructions: name, herdr_hint: name, herdr_command: name,
})
export type AcpLoginGuide = z.infer<typeof acpLoginGuideSchema>
