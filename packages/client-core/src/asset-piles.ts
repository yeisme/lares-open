import type { ArtifactItem } from '@pa/contracts'
import { ASSET_PILE_POLICIES, ASSET_PILE_POLICY_DEFAULT, type AssetPilePolicy } from './asset-library'

export { ASSET_PILE_POLICIES, ASSET_PILE_POLICY_DEFAULT }
export interface AssetPileIndex {
  order: string[]
  pileOf: Map<string, string>
  members: Map<string, string[]>
  cover: Map<string, string>
  expandedSet: Set<string>
}

export function buildPileIndex(items: readonly ArtifactItem[], policy: AssetPilePolicy = ASSET_PILE_POLICY_DEFAULT, expanded: ReadonlySet<string> = new Set()): AssetPileIndex {
  const groups = new Map<string, string[]>()
  const covers = new Map<string, string>()
  const pileOf = new Map<string, string>()
  const order: string[] = []
  for (const item of items) {
    let key = item.pile_ref
    if (!key && policy === 'by_run' && item.run_ref) key = 'run:' + item.run_ref
    if (!key) continue
    const members = groups.get(key)
    if (members) members.push(item.artifact_ref)
    else groups.set(key, [item.artifact_ref])
    if (item.pile_cover && !covers.has(key)) covers.set(key, item.artifact_ref)
    pileOf.set(item.artifact_ref, key)
  }
  const members = new Map<string, string[]>()
  const cover = new Map<string, string>()
  const pileKeys = new Set<string>()
  for (const [key, refs] of groups) {
    if (refs.length < 2) {
      for (const ref of refs) pileOf.delete(ref)
      continue
    }
    members.set(key, refs)
    cover.set(key, covers.get(key) ?? refs[0]!)
    pileKeys.add(key)
  }
  const emitted = new Set<string>()
  for (const item of items) {
    const key = pileOf.get(item.artifact_ref)
    if (!key || !pileKeys.has(key)) {
      order.push(item.artifact_ref)
      continue
    }
    if (emitted.has(key)) continue
    emitted.add(key)
    order.push(...(expanded.has(key) ? members.get(key)! : [key]))
  }
  return { order, pileOf, members, cover, expandedSet: new Set(expanded) }
}
