import { z } from 'zod'

export const QuickOpenEntrySchema = z.object({
  path: z.string().min(1),
  name: z.string().min(1),
  machine_ref: z.string().default('local'),
  size_bytes: z.number().int().nonnegative().default(0),
  is_sensitive_config: z.boolean().default(false),
})
export type QuickOpenEntry = z.infer<typeof QuickOpenEntrySchema>

export const WorkspaceSearchQuerySchema = z.object({
  query: z.string().min(1),
  regex: z.boolean().default(false),
  case_sensitive: z.boolean().default(false),
  include_glob: z.string().optional(),
  exclude_glob: z.string().optional(),
  max_results: z.number().int().min(1).max(500).default(150),
})
export type WorkspaceSearchQuery = z.infer<typeof WorkspaceSearchQuerySchema>

export const WorkspaceSearchHitSchema = z.object({
  path: z.string().min(1),
  line: z.number().int().positive(),
  column: z.number().int().positive().default(1),
  preview: z.string(),
})
export type WorkspaceSearchHit = z.infer<typeof WorkspaceSearchHitSchema>

export const SymbolOutlineNodeSchema = z.object({
  name: z.string().min(1),
  kind: z.enum(['class', 'interface', 'type', 'function', 'method', 'const', 'struct', 'heading']),
  line: z.number().int().positive(),
  depth: z.number().int().nonnegative().default(0),
})
export type SymbolOutlineNode = z.infer<typeof SymbolOutlineNodeSchema>

export const DiagnosticItemSchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  line: z.number().int().positive(),
  severity: z.enum(['error', 'warning', 'info']),
  source: z.string().default('typecheck'),
  message: z.string().min(1),
})
export type DiagnosticItem = z.infer<typeof DiagnosticItemSchema>

export const TestRunCaseSchema = z.object({
  id: z.string().min(1),
  file: z.string().min(1),
  name: z.string().min(1),
  status: z.enum(['passed', 'failed', 'running', 'skipped']),
  duration_ms: z.number().int().nonnegative().default(0),
  error_excerpt: z.string().optional(),
})
export type TestRunCase = z.infer<typeof TestRunCaseSchema>

export const InlineFileWriteRequestSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
  expected_mtime_ms: z.number().int().nonnegative().optional(),
})
export type InlineFileWriteRequest = z.infer<typeof InlineFileWriteRequestSchema>
