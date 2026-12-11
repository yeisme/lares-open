// Single source of truth for ecosystem delegator targets and the ambient-HUD
// readiness channel keys. The server keeps a byte-for-byte mirror
// (`server/src/ecosystem/index.ts` `ECOSYSTEM_TARGETS`, `server/src/panes/index.ts`
// readiness keys) because the server package does not depend on `@pa/contracts`;
// conformance between the two is asserted in
// `server/tests/ecosystem-delegators.test.ts`.

/** Typed delegation targets the ecosystem hub can drive via their public CLIs. */
export const ECOSYSTEM_DELEGATORS = [
  'pinax',
  'drivebridge',
  'sonora',
  'anatomia',
  'scaena',
  'auctra',
  'gateway',
] as const
export type EcosystemDelegator = (typeof ECOSYSTEM_DELEGATORS)[number]

/**
 * Readiness channels surfaced by the ambient HUD (`AmbientHudView.ecosystem_readiness`).
 * `eikona` is the image-generation CLI (driven through `delegateImageGeneration`,
 * not a typed delegator); `aigora_video` is the video channel served by the
 * `gateway` delegator.
 */
export const ECOSYSTEM_READINESS_KEYS = [
  'eikona',
  'aigora_video',
  'scaena',
  'sonora',
  'auctra',
  'pinax',
  'drivebridge',
] as const
export type EcosystemReadinessKey = (typeof ECOSYSTEM_READINESS_KEYS)[number]

/**
 * Delegator -> readiness channel. `'none'` marks channels with no HUD surface yet
 * (`anatomia`) so the gap is explicit instead of silently dropped from mappings.
 */
export const READINESS_KEY_BY_DELEGATOR: Record<EcosystemDelegator, EcosystemReadinessKey | 'none'> = {
  pinax: 'pinax',
  drivebridge: 'drivebridge',
  sonora: 'sonora',
  anatomia: 'none',
  scaena: 'scaena',
  auctra: 'auctra',
  gateway: 'aigora_video',
}

/** Readiness channel -> delegator. `eikona` has no typed delegator (image path only). */
export const DELEGATOR_BY_READINESS_KEY: Record<EcosystemReadinessKey, EcosystemDelegator | 'none'> = {
  eikona: 'none',
  aigora_video: 'gateway',
  scaena: 'scaena',
  sonora: 'sonora',
  auctra: 'auctra',
  pinax: 'pinax',
  drivebridge: 'drivebridge',
}

/**
 * Display owners for genui `ecosystem_artifact` blocks (re-exported by
 * `social-workos.ts` as `ECOSYSTEM_OWNERS`). Mechanically derived from the
 * readiness keys: every channel except `aigora_video` (a transport alias of the
 * `gateway` delegator, not a standalone project), plus display-only `manju` and
 * `unknown`. Order is stable; do not reorder without checking pickEnum consumers.
 */
export const ECOSYSTEM_GENUI_OWNERS = [
  'pinax',
  'drivebridge',
  'eikona',
  'scaena',
  'sonora',
  'auctra',
  'manju',
  'unknown',
] as const
export type EcosystemGenuiOwner = (typeof ECOSYSTEM_GENUI_OWNERS)[number]

export function normalizeEcosystemDelegator(raw: unknown): EcosystemDelegator | undefined {
  return typeof raw === 'string' && (ECOSYSTEM_DELEGATORS as readonly string[]).includes(raw)
    ? (raw as EcosystemDelegator)
    : undefined
}

export function normalizeEcosystemReadinessKey(raw: unknown): EcosystemReadinessKey | undefined {
  return typeof raw === 'string' && (ECOSYSTEM_READINESS_KEYS as readonly string[]).includes(raw)
    ? (raw as EcosystemReadinessKey)
    : undefined
}
