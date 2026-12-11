import { stripSecrets } from './util.js';

export type MemoryFactStatus = 'active' | 'superseded' | 'contested';

export type MemoryFact = {
  fact_ref: string;
  space_ref: string;
  topic: string;
  text: string;
  status: MemoryFactStatus;
  superseded_by?: string;
  valid_from: string;
  valid_until?: string;
};

export type ContextPack = {
  schema: 'assistant.context_pack.v1';
  space_ref: string;
  max_bytes: number;
  byte_length: number;
  active_facts: Array<{ fact_ref: string; topic: string; text: string; valid_from: string }>;
  taste_rules: string[];
  chemistry_notes: string[];
  serialized_prompt: string;
};

/**
 * Same topic in the same space:
 * - Default ('supersede'): newest fact supersedes previous active facts and stamps valid_until.
 * - 'contest': conflicting text marks both existing active peers and incoming fact as 'contested'
 *   until a human resolves them; neither enters prompt context while contested.
 */
export function admitFact(
  existing: MemoryFact[],
  incoming: MemoryFact,
  opts: { mode?: 'supersede' | 'contest' } = {},
): MemoryFact[] {
  const peers = existing.filter(
    (f) => f.space_ref === incoming.space_ref && f.topic === incoming.topic && (f.status === 'active' || f.status === 'contested'),
  );
  const next = existing.map((f) => ({ ...f }));
  const cleanText = stripSecrets(incoming.text);

  if (opts.mode === 'contest' && peers.some((f) => f.text !== cleanText)) {
    for (const peer of peers) {
      const row = next.find((f) => f.fact_ref === peer.fact_ref);
      if (row && row.status === 'active') row.status = 'contested';
    }
    next.push({ ...incoming, text: cleanText, status: 'contested', superseded_by: undefined });
    return next;
  }

  for (const peer of peers) {
    const row = next.find((f) => f.fact_ref === peer.fact_ref);
    if (row && row.status === 'active') {
      row.status = 'superseded';
      row.superseded_by = incoming.fact_ref;
      row.valid_until = incoming.valid_from;
    }
  }
  next.push({ ...incoming, text: cleanText, status: 'active', superseded_by: undefined, valid_until: undefined });
  return next;
}

/** Human resolution of a contested or active fact within its topic chain. */
export function resolveContestedFact(
  existing: MemoryFact[],
  factRef: string,
  decision: 'keep' | 'discard',
  nowIso: string,
): MemoryFact[] {
  const next = existing.map((f) => ({ ...f }));
  const target = next.find((f) => f.fact_ref === factRef);
  if (!target) return next;

  if (decision === 'keep') {
    for (const peer of next) {
      if (peer.space_ref === target.space_ref && peer.topic === target.topic && peer.fact_ref !== factRef && peer.status !== 'superseded') {
        peer.status = 'superseded';
        peer.superseded_by = factRef;
        peer.valid_until = nowIso;
      }
    }
    target.status = 'active';
    target.superseded_by = undefined;
    target.valid_until = undefined;
    return next;
  }

  target.status = 'superseded';
  target.valid_until = nowIso;
  const remainingContested = next.filter(
    (f) => f.space_ref === target.space_ref && f.topic === target.topic && f.status === 'contested',
  );
  if (remainingContested.length === 1) {
    remainingContested[0]!.status = 'active';
  }
  return next;
}

export function factsForPrompt(facts: MemoryFact[], spaceRef: string, maxBytes = 2048): MemoryFact[] {
  const active = facts.filter((f) => f.space_ref === spaceRef && f.status === 'active');
  const packed: MemoryFact[] = [];
  let used = 0;
  const enc = new TextEncoder();
  for (const fact of active) {
    const size = enc.encode(fact.text).byteLength;
    if (used + size > maxBytes) break;
    packed.push(fact);
    used += size;
  }
  return packed;
}

/** Build a cross-harness, space-isolated ContextPack strictly bounded by `max_bytes` (default 2048). */
export function buildContextPack(input: {
  space_ref: string;
  facts: MemoryFact[];
  taste_rules?: string[];
  chemistry_notes?: string[];
  max_bytes?: number;
}): ContextPack {
  const maxBytes = Math.max(256, Math.min(8192, input.max_bytes ?? 2048));
  const enc = new TextEncoder();
  const lines: string[] = [`[space:${input.space_ref}]`];
  let byteLen = enc.encode(lines[0]! + '\n').byteLength;

  const tryPushLine = (line: string): boolean => {
    const safe = stripSecrets(line).replace(/\s+/g, ' ').trim();
    if (!safe) return false;
    const cost = enc.encode(safe + '\n').byteLength;
    if (byteLen + cost > maxBytes) return false;
    lines.push(safe);
    byteLen += cost;
    return true;
  };

  const activeFacts: ContextPack['active_facts'] = [];
  for (const f of input.facts) {
    if (f.space_ref !== input.space_ref || f.status !== 'active') continue;
    const safeText = stripSecrets(f.text).replace(/\s+/g, ' ').trim();
    if (tryPushLine(`fact(${f.topic}): ${safeText}`)) {
      activeFacts.push({ fact_ref: f.fact_ref, topic: f.topic, text: safeText, valid_from: f.valid_from });
    }
  }

  const packedTastes: string[] = [];
  for (const rule of input.taste_rules ?? []) {
    const safeRule = stripSecrets(rule).replace(/\s+/g, ' ').trim();
    if (tryPushLine(`taste: ${safeRule}`)) packedTastes.push(safeRule);
  }

  const packedChem: string[] = [];
  for (const note of input.chemistry_notes ?? []) {
    const safeNote = stripSecrets(note).replace(/\s+/g, ' ').trim();
    if (tryPushLine(`chemistry: ${safeNote}`)) packedChem.push(safeNote);
  }

  const serialized = lines.join('\n');
  return {
    schema: 'assistant.context_pack.v1',
    space_ref: input.space_ref,
    max_bytes: maxBytes,
    byte_length: enc.encode(serialized).byteLength,
    active_facts: activeFacts,
    taste_rules: packedTastes,
    chemistry_notes: packedChem,
    serialized_prompt: serialized,
  };
}
