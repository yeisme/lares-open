import { z } from 'zod'

export const RICH_CALLOUT_KINDS = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'] as const
export type RichCalloutKind = (typeof RICH_CALLOUT_KINDS)[number]

export const RichDocumentBlockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('heading'), level: z.number().int().min(1).max(4), id: z.string(), text: z.string() }),
  z.object({ type: z.literal('paragraph'), text: z.string() }),
  z.object({ type: z.literal('callout'), kind: z.enum(RICH_CALLOUT_KINDS), text: z.string() }),
  z.object({ type: z.literal('math'), latex: z.string() }),
  z.object({ type: z.literal('mermaid'), source: z.string() }),
  z.object({ type: z.literal('code'), language: z.string().default('text'), file_hint: z.string().optional(), code: z.string() }),
  z.object({ type: z.literal('table'), headers: z.array(z.string()), rows: z.array(z.array(z.string())) }),
  z.object({ type: z.literal('checklist'), items: z.array(z.object({ text: z.string(), checked: z.boolean() })) }),
  z.object({ type: z.literal('details'), summary: z.string(), body: z.string(), default_open: z.boolean().default(false) }),
  z.object({ type: z.literal('image'), src: z.string(), alt: z.string().default(''), caption: z.string().optional() }),
])
export type RichDocumentBlock = z.infer<typeof RichDocumentBlockSchema>

export const RichDocumentSchema = z.object({
  schema: z.literal('lares.rich_document.v1'),
  path: z.string().optional(),
  title: z.string().min(1),
  raw_markdown: z.string(),
  blocks: z.array(RichDocumentBlockSchema),
  toc: z.array(z.object({ id: z.string(), level: z.number().int(), text: z.string() })).default([]),
  updated_at: z.string(),
})
export type RichDocument = z.infer<typeof RichDocumentSchema>

export const MediaAnnotationSchema = z.object({
  id: z.string().min(1),
  media_ref: z.string().min(1),
  kind: z.enum(['rect', 'arrow', 'point']),
  x_pct: z.number().min(0).max(100),
  y_pct: z.number().min(0).max(100),
  w_pct: z.number().min(0).max(100).optional(),
  h_pct: z.number().min(0).max(100).optional(),
  note: z.string().min(1),
})
export type MediaAnnotation = z.infer<typeof MediaAnnotationSchema>

export const VideoCutSegmentSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  start_sec: z.number().nonnegative(),
  end_sec: z.number().nonnegative(),
  decision: z.enum(['keep', 'review', 'cut']),
  confidence: z.number().min(0).max(1),
})
export type VideoCutSegment = z.infer<typeof VideoCutSegmentSchema>

export const AudioTranscriptCueSchema = z.object({
  id: z.string().min(1),
  start_sec: z.number().nonnegative(),
  end_sec: z.number().nonnegative(),
  speaker: z.string().optional(),
  text: z.string().min(1),
})
export type AudioTranscriptCue = z.infer<typeof AudioTranscriptCueSchema>

export const MediaCategorySchema = z.enum(['image', 'video', 'audio', 'pdf', 'table', 'svg', 'html', 'model3d'])
export type MediaCategory = z.infer<typeof MediaCategorySchema>
