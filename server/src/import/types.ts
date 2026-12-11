export const IMPORT_SOURCES = ['hermes', 'openclaw', 'agentes_chat'] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];
export type ImportKind = 'bot' | 'skill' | 'routine';
export type ImportAction = 'create' | 'skip_exists' | 'unsupported';

/** Sanitized, normalized item produced by a pure parser. Never holds raw payload content beyond these fields. */
export interface ParsedItem {
  kind: ImportKind;
  name: string;
  notes: string[];
  /** Set by the parser when the item cannot be mapped (the preview shows it as `unsupported`). */
  unsupported?: boolean;
  bot?: { role_summary: string };
  skill?: { description: string };
  routine?: { prompt: string; schedule_label: string; next_at?: string };
}

export interface ParseResult {
  items: ParsedItem[];
  /** Notes that are not tied to one item (for example channels or memory that have no counterpart). */
  gaps: string[];
}

export const MAX_ITEMS = 200;
export const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
export const PREVIEW_TTL_MS = 15 * 60 * 1000;
