import { z } from 'zod'
import { normalizeCollectionPath } from './asset-library'

const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_.:-]+$/)
const variableName = z.string().max(80).regex(/^[\p{L}_][\p{L}\p{N}_]*$/u)
  .refine((key) => !['__proto__', 'prototype', 'constructor'].includes(key))
const ids = z.array(id).max(64)
const style = z.string().max(300)
const systemPrompt = z.string().max(32_768)

export const botPromptConfigSchema = z.object({
  template_id: id.optional(),
  system_prompt: systemPrompt,
  injected_skill_ids: ids,
  /** Normalized asset library collection paths. */
  knowledge_pocket_ids: z.array(z.string().refine((s) => normalizeCollectionPath(s) === s)).max(32),
  output_style: style,
  variables: z.record(variableName, z.string().max(2048)).refine((v) => Object.keys(v).length <= 64).optional(),
})
export type BotPromptConfig = z.infer<typeof botPromptConfigSchema>

export const promptTemplateSchema = z.object({
  id, name: z.string().trim().min(1).max(100), category: z.string().trim().min(1).max(80),
  description: z.string().max(1000), system_prompt: systemPrompt,
  variables: z.array(variableName).max(64), recommended_skills: ids, recommended_tools: ids,
  output_style: style, builtin: z.boolean(),
})
export type PromptTemplateRecord = z.infer<typeof promptTemplateSchema>

export interface SkillCatalogEntry {
  skill_id: string
  name: string
  description: string
  source: 'builtin' | 'repo' | 'user'
  tags: string[]
  /** Redacted instruction text, up to 600 Unicode code points. */
  excerpt: string
}

export interface CompiledBotPromptPreview {
  compiled_prompt: string
  estimated_tokens: number
  /** IDs, in the order used in compiled_prompt. */
  applied_template?: string
  applied_skills: string[]
  applied_pockets: string[]
}
