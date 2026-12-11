/**
 * Server-side thin adapter over `@pa/contracts` (`packages/contracts/src/lares-bot.ts`).
 *
 * Eliminates the 1,689-line duplicate mirror by re-exporting all pure declarative
 * schemas, enums, parsers, and verifiers directly from `packages/contracts`, keeping
 * only server-specific `ControlPlaneApiError` wrappers, `node:crypto` SHA-256 helper,
 * and `Genome <-> LaresBotDossier` projections for `server/src/social/genome.ts`.
 */
import { createHash } from 'node:crypto';
import {
  defaultAppearance,
  parseAppearance,
} from '../../../packages/contracts/src/appearance.js';
import {
  projectLaresBotToLegacyGenome as projectBotToClientGenome,
  projectLegacyGenomeToLaresBot as projectClientGenomeToBot,
  sealLaresBotDossier as sealContractDossier,
  sealLaresBotPack as sealContractPack,
  verifyLaresBotDossier,
  verifyLaresBotPack,
  type LaresBotDossier,
  type LaresBotDossierDraft,
  type LaresBotPack,
  type LaresBotPackDraft,
} from '../../../packages/contracts/src/lares-bot.js';
import {
  LOCKED_PREVIEW,
  canonicalJson,
  looksSecret,
  type BotGenome,
  type MemoryScopeV3,
  type ModelTier,
  type OverBudgetPolicy,
  type ParseResult,
  type RuntimeRef,
  type SoulArchetype,
  type SoulTone,
  type StationProp,
} from '../../../packages/contracts/src/social-workos.js';
import { validateAppearance } from '../appearance.js';
import { ControlPlaneApiError } from '../errors.js';
import type { Genome, Rank } from '../social/genome.js';

export * from '../../../packages/contracts/src/lares-bot.js';
export {
  LOCKED_PREVIEW,
  canonicalJson,
  defaultAppearance,
  looksSecret,
  parseAppearance,
  type ParseResult,
};

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function digestOf(v: unknown): string {
  return `sha256:${sha256Hex(canonicalJson(v))}`;
}

export function sealLaresBotDossier(draft: LaresBotDossierDraft): LaresBotDossier {
  try {
    return sealContractDossier(draft);
  } catch (err) {
    throw new ControlPlaneApiError(
      400,
      'invalid_argument',
      err instanceof Error ? err.message : 'Invalid LaresBotDossier draft',
      false,
      'fix_request',
    );
  }
}

export function validateLaresBotDossierOrThrow(raw: unknown): LaresBotDossier {
  const res = verifyLaresBotDossier(raw);
  if (!res.ok) {
    throw new ControlPlaneApiError(400, 'invalid_argument', res.reason, false, 'fix_request');
  }
  return res.value;
}

export function sealLaresBotPack(draft: LaresBotPackDraft): LaresBotPack {
  try {
    return sealContractPack(draft);
  } catch (err) {
    throw new ControlPlaneApiError(
      400,
      'invalid_argument',
      err instanceof Error ? err.message : 'Invalid LaresBotPack draft',
      false,
      'fix_request',
    );
  }
}

export function validateLaresBotPackOrThrow(raw: unknown): LaresBotPack {
  const res = verifyLaresBotPack(raw);
  if (!res.ok) {
    throw new ControlPlaneApiError(400, 'invalid_argument', res.reason, false, 'fix_request');
  }
  return res.value;
}

export function projectLegacyGenomeToLaresBot(genome: Genome): LaresBotDossier {
  const rawBase =
    genome.appearance && typeof genome.appearance.base === 'object' && genome.appearance.base
      ? genome.appearance.base
      : genome.appearance;
  const baseAppearance = parseAppearance(rawBase) ?? defaultAppearance();
  const clientGenome: BotGenome = {
    schema: 'assistant.bot_genome.v1',
    bot_ref: genome.ref,
    name: genome.name,
    ...(genome.blueprint_ref ? { blueprint_ref: genome.blueprint_ref } : {}),
    appearance: {
      base: baseAppearance,
      station_prop: genome.appearance.station_prop as StationProp,
      state_slots: {},
    },
    soul: {
      archetype: genome.soul.archetype as SoulArchetype,
      tone: genome.soul.tone as SoulTone,
      motto: genome.soul.motto,
      redlines: genome.soul.redlines,
    },
    charter: genome.charter,
    loadout: {
      runtime_ref: genome.loadout.runtime_ref as RuntimeRef,
      model_tier: genome.loadout.model_tier as ModelTier,
      skill_refs: genome.loadout.skill_refs,
      mcp_tool_scopes: genome.loadout.mcp_tool_scopes,
      connector_refs: genome.loadout.connector_refs,
    },
    compensation_guard: {
      daily_budget_units: genome.compensation_guard.daily_budget_units,
      spent_today_units: genome.compensation_guard.spent_today_units,
      autonomy_ceiling: genome.compensation_guard.autonomy_ceiling,
      over_budget_policy: genome.compensation_guard.over_budget_policy as OverBudgetPolicy,
    },
    career: {
      memory_scopes: genome.career.memory_scopes as MemoryScopeV3[],
      completed_quests: genome.career.completed_quests,
      first_pass_accept_rate: genome.career.first_pass_accept_rate,
      taste_hits: genome.career.taste_hits,
      rank: genome.career.rank,
    },
  };
  const projected = projectClientGenomeToBot(clientGenome);
  if (genome.blueprint_ref && projected.archetype_id === 'custom') {
    const fromBp = projectClientGenomeToBot({ ...clientGenome, bot_ref: genome.blueprint_ref });
    if (fromBp.archetype_id !== 'custom') {
      const { manifest_digest: _drop, ...body } = fromBp;
      void _drop;
      return sealLaresBotDossier({ ...body, bot_id: projected.bot_id });
    }
  }
  return projected;
}

export function projectLaresBotToLegacyGenome(
  dossier: LaresBotDossier,
  opts?: { owner_ref?: string; space_ref?: string; revision?: number },
): Genome {
  const projected = projectBotToClientGenome(dossier);
  const spaceRef = opts?.space_ref ?? 'space_default';
  const ownerRef = opts?.owner_ref ?? 'owner_local';
  const revision = opts?.revision ?? 1;
  const rank: Rank = projected.career.rank;
  const validatedAppearance = validateAppearance(dossier.appearance);
  return {
    ref: projected.bot_ref,
    owner_ref: ownerRef,
    space_ref: spaceRef,
    revision,
    schema: 'assistant.bot_genome.v1',
    name: projected.name,
    ...(dossier.archetype_id !== 'custom' ? { blueprint_ref: `bp_${dossier.archetype_id}` } : {}),
    appearance: {
      ...validatedAppearance,
      base: validatedAppearance,
      station_prop: projected.appearance.station_prop,
      state: 'idle',
    },
    soul: {
      archetype: projected.soul.archetype,
      tone: projected.soul.tone,
      motto: projected.soul.motto ?? '',
      redlines: [...projected.soul.redlines],
    },
    charter: {
      ...projected.charter,
      space_ref: spaceRef,
    },
    loadout: { ...projected.loadout },
    compensation_guard: {
      daily_budget_units: projected.compensation_guard.daily_budget_units,
      spent_today_units: 0,
      spent_day: '',
      autonomy_ceiling: projected.compensation_guard.autonomy_ceiling,
      over_budget_policy: projected.compensation_guard.over_budget_policy,
    },
    career: {
      memory_scopes: [...projected.career.memory_scopes],
      completed_quests: 0,
      first_pass_accept_rate: 0,
      accepted_first_pass: 0,
      taste_hits: 0,
      rank,
      lead_eligible: rank === 'L4_lead',
      max_concurrency: 1,
    },
    duty: 'on',
    activity: 'idle',
  };
}
