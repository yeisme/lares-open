import type { RunEventSource } from '../spine/run-events.js';
import { dedupeKey as spineDedupeKey } from '../spine/run-events.js';
import type { RunEventAppend } from './types.js';
import { normalizeRunEventPaths } from './paths.js';

export const RUN_EVENT_SCHEMA = 'assistant.run_event.v1' as const;
export const RUN_EVENT_SOURCE_PRIORITY: Readonly<Record<RunEventSource, number>> = { native: 3, hook: 2, transcript: 1 };
export type RunEventContract = RunEventAppend;
export type RunEventCursor = { owner_ref: string; seq: number };
export const runEventDedupeKey = spineDedupeKey;

/** Runtime boundary assertion for metadata-only event rows. */
export function assertRunEventContract(event: RunEventAppend): void {
  // Normalize before validation and persistence so host paths cannot bypass the
  // metadata-only contract via Windows, UNC, or home-relative spellings.
  normalizeRunEventPaths(event);
  if (event.schema !== RUN_EVENT_SCHEMA) throw new TypeError('invalid run event schema');
  if (!event.owner_ref || !event.dedupe_key || !event.run_id || !Number.isSafeInteger(event.seq) || event.seq < 1) {
    throw new TypeError('invalid run event identity or sequence');
  }
  const serialized = JSON.stringify(event);
  if (/prompt|raw_payload|authorization|private key|bearer\s|(?:^|[\s"'=:(])\/(?:[^\s"'/]+\/)+[^\s"']*/i.test(serialized)) {
    throw new TypeError('run event contains redacted metadata');
  }
}

export function compareCursor(a: RunEventCursor, b: RunEventCursor): number {
  if (a.owner_ref !== b.owner_ref) throw new TypeError('cursor owner mismatch');
  return a.seq - b.seq;
}
