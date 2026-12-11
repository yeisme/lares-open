export type BuiltInPaneId = 'chat' | 'workspace' | 'inspector' | 'memory' | 'ade' | 'team' | 'plan' | 'stage' | 'queue' | 'roster'
export type PaneId = BuiltInPaneId | `agent_pane:${string}`
export type PaneSplitDirection = 'row' | 'column'
export type PaneDropZone5 = 'top' | 'bottom' | 'left' | 'right' | 'center'
export interface PaneLeafGroupNode { kind: 'leaf'; id: string; tabs: PaneId[]; activeTab: PaneId }
export interface PaneSplitNode { kind: 'split'; id: string; direction: PaneSplitDirection; ratio: number; first: PaneNode; second: PaneNode }
export type PaneNode = PaneSplitNode | PaneLeafGroupNode
export interface FloatingPaneSpec { paneId: PaneId; rect: { x: number; y: number; w: number; h: number }; sourceLeafId?: string }
export interface PaneLayoutTree { version: 2; root: PaneNode; floats: FloatingPaneSpec[]; maximizedLeafId: string | null; activePreset?: string }
export interface PanePresetSpec { id: string; label: string; tree: PaneLayoutTree }
export interface PersistedPaneLayout { dock?: 'right' | 'bottom' | 'left'; splitSecondary?: boolean; secondaryTab?: string; splitTab?: string; tabOrder?: string[]; splitRatio?: number; paneTreeV2?: unknown }

const clampRatio = (n: number) => Math.min(0.85, Math.max(0.15, Number.isFinite(n) ? n : 0.5))
const leaf = (id: PaneId, tabs: PaneId[] = [id]): PaneLeafGroupNode => ({ kind: 'leaf', id: 'leaf_' + id.replace(/[^a-z0-9_-]/gi, '_'), tabs, activeTab: id })
const split = (id: string, direction: PaneSplitDirection, ratio: number, first: PaneNode, second: PaneNode): PaneSplitNode => ({ kind: 'split', id, direction, ratio: clampRatio(ratio), first, second })
const nodeIds = (n: PaneNode, ids = new Set<string>()): Set<string> => { ids.add(n.id); if (n.kind === 'split') { nodeIds(n.first, ids); nodeIds(n.second, ids) }; return ids }
const uniqueNodeId = (root: PaneNode, base: string): string => { const ids = nodeIds(root); if (!ids.has(base)) return base; let suffix = 2; while (ids.has(base + '_' + suffix)) suffix++; return base + '_' + suffix }
const leafWithUniqueId = (root: PaneNode, paneId: PaneId): PaneLeafGroupNode => ({ ...leaf(paneId), id: uniqueNodeId(root, leaf(paneId).id) })
const replace = (n: PaneNode, id: string, next: PaneNode): PaneNode => n.kind === 'leaf' ? (n.id === id ? next : n) : { ...n, first: replace(n.first, id, next), second: replace(n.second, id, next) }
const paneIds = (n: PaneNode): PaneId[] => n.kind === 'leaf' ? n.tabs : paneIds(n.first).concat(paneIds(n.second))
const remove = (n: PaneNode, id: PaneId): { node: PaneNode | null; removed: boolean } => {
  if (n.kind === 'leaf') { if (!n.tabs.includes(id)) return { node: n, removed: false }; const tabs = n.tabs.filter((x) => x !== id); return tabs.length ? { node: { ...n, tabs, activeTab: n.activeTab === id ? tabs[0] : n.activeTab }, removed: true } : { node: null, removed: true } }
  const first = remove(n.first, id); if (first.removed) return { node: first.node ? { ...n, first: first.node } : n.second, removed: true }
  const second = remove(n.second, id); if (second.removed) return { node: second.node ? { ...n, second: second.node } : n.first, removed: true }
  return { node: n, removed: false }
}
const visit = (n: PaneNode, fn: (node: PaneNode) => PaneNode): PaneNode => n.kind === 'leaf' ? fn(n) : fn({ ...n, first: visit(n.first, fn), second: visit(n.second, fn) })

export function createDefaultPaneTree(): PaneLayoutTree { return { version: 2, root: leaf('chat', ['chat', 'plan']), floats: [], maximizedLeafId: null } }
export function findLeaf(n: PaneNode, id: string): PaneLeafGroupNode | null { return n.kind === 'leaf' ? (n.id === id ? n : null) : findLeaf(n.first, id) ?? findLeaf(n.second, id) }
export function findLeafByPane(n: PaneNode, id: PaneId): PaneLeafGroupNode | null { return n.kind === 'leaf' ? (n.tabs.includes(id) ? n : null) : findLeafByPane(n.first, id) ?? findLeafByPane(n.second, id) }
export function splitLeaf(tree: PaneLayoutTree, targetLeafId: string, direction: PaneSplitDirection, side: 'before' | 'after', paneId: PaneId): PaneLayoutTree {
  const target = findLeaf(tree.root, targetLeafId); if (!target || paneIds(tree.root).includes(paneId)) return tree
  const newLeaf = leafWithUniqueId(tree.root, paneId)
  const next = side === 'before' ? split(uniqueNodeId(tree.root, 'split_' + targetLeafId + '_' + paneId), direction, 0.5, newLeaf, target) : split(uniqueNodeId(tree.root, 'split_' + targetLeafId + '_' + paneId), direction, 0.5, target, newLeaf)
  return { ...tree, root: replace(tree.root, targetLeafId, next), maximizedLeafId: null }
}
export function movePaneToDropZone(tree: PaneLayoutTree, sourcePaneId: PaneId, targetLeafId: string, zone: PaneDropZone5): PaneLayoutTree {
  const source = findLeafByPane(tree.root, sourcePaneId); if (!source || !findLeaf(tree.root, targetLeafId)) return tree
  const removed = remove(tree.root, sourcePaneId); if (!removed.node) return createDefaultPaneTree(); const base = { ...tree, root: removed.node, maximizedLeafId: null }; const target = findLeaf(base.root, targetLeafId); if (!target) return tree
  if (zone === 'center') return { ...base, root: replace(base.root, targetLeafId, { ...target, tabs: [...new Set(target.tabs.concat(sourcePaneId))], activeTab: sourcePaneId }) }
  return splitLeaf(base, targetLeafId, zone === 'top' || zone === 'bottom' ? 'column' : 'row', zone === 'top' || zone === 'left' ? 'before' : 'after', sourcePaneId)
}
export function reorderTabsInLeaf(tree: PaneLayoutTree, leafId: string, fromIndex: number, toIndex: number): PaneLayoutTree { const l = findLeaf(tree.root, leafId); if (!l || fromIndex < 0 || toIndex < 0 || fromIndex >= l.tabs.length || toIndex >= l.tabs.length) return tree; const tabs = l.tabs.slice(); const item = tabs.splice(fromIndex, 1)[0]; tabs.splice(toIndex, 0, item); return { ...tree, root: replace(tree.root, leafId, { ...l, tabs }) } }
export function setLeafActiveTab(tree: PaneLayoutTree, leafId: string, paneId: PaneId): PaneLayoutTree { const l = findLeaf(tree.root, leafId); return !l || !l.tabs.includes(paneId) ? tree : { ...tree, root: replace(tree.root, leafId, { ...l, activeTab: paneId }) } }
export function resizeSplit(tree: PaneLayoutTree, splitId: string, nextRatio: number): PaneLayoutTree { return { ...tree, root: visit(tree.root, (n) => n.kind === 'split' && n.id === splitId ? { ...n, ratio: clampRatio(nextRatio) } : n) } }
export function closePane(tree: PaneLayoutTree, paneId: PaneId): PaneLayoutTree { const removed = remove(tree.root, paneId); return removed.node ? { ...tree, root: removed.node, floats: tree.floats.filter((f) => f.paneId !== paneId), maximizedLeafId: null } : createDefaultPaneTree() }
export function toggleMaximizeLeaf(tree: PaneLayoutTree, leafId: string): PaneLayoutTree { return findLeaf(tree.root, leafId) ? { ...tree, maximizedLeafId: tree.maximizedLeafId === leafId ? null : leafId } : tree }
export function detachToFloat(tree: PaneLayoutTree, paneId: PaneId, rect: FloatingPaneSpec['rect']): PaneLayoutTree { const source = findLeafByPane(tree.root, paneId); if (!source || tree.floats.some((f) => f.paneId === paneId)) return tree; const removed = remove(tree.root, paneId); return removed.node ? { ...tree, root: removed.node, floats: tree.floats.concat({ paneId, rect, sourceLeafId: source.id }), maximizedLeafId: null } : tree }
export function updateFloatRect(tree: PaneLayoutTree, paneId: PaneId, rect: FloatingPaneSpec['rect']): PaneLayoutTree { return { ...tree, floats: tree.floats.map((f) => f.paneId === paneId ? { ...f, rect } : f) } }
export function redockFloat(tree: PaneLayoutTree, paneId: PaneId, targetLeafId: string, zone: PaneDropZone5): PaneLayoutTree {
  if (!tree.floats.some((f) => f.paneId === paneId)) return tree
  const base = { ...tree, floats: tree.floats.filter((f) => f.paneId !== paneId) }
  const target = findLeaf(base.root, targetLeafId)
  if (!target) return tree
  if (zone === 'center') return { ...base, root: replace(base.root, targetLeafId, { ...target, tabs: [...new Set(target.tabs.concat(paneId))], activeTab: paneId }), maximizedLeafId: null }
  return splitLeaf(base, targetLeafId, zone === 'top' || zone === 'bottom' ? 'column' : 'row', zone === 'top' || zone === 'left' ? 'before' : 'after', paneId)
}
export function migrateLegacyPaneLayout(legacy: PersistedPaneLayout): PaneLayoutTree {
  if (legacy?.paneTreeV2 && typeof legacy.paneTreeV2 === 'object' && (legacy.paneTreeV2 as PaneLayoutTree).version === 2) return structuredClone(legacy.paneTreeV2 as PaneLayoutTree)
  const order = [...new Set((legacy.tabOrder ?? []).filter((x): x is string => typeof x === 'string' && x.length > 0))] as PaneId[]; const tabs: PaneId[] = order.length ? order : ['chat']; let tree: PaneLayoutTree = { ...createDefaultPaneTree(), root: leaf(tabs[0], tabs) }
  if (legacy.splitSecondary && legacy.secondaryTab && !paneIds(tree.root).includes(legacy.secondaryTab as PaneId)) tree = splitLeaf(tree, tree.root.id, legacy.dock === 'bottom' ? 'column' : 'row', 'after', legacy.secondaryTab as PaneId)
  if (legacy.splitTab && legacy.splitSecondary && !paneIds(tree.root).includes(legacy.splitTab as PaneId)) { const target = tree.root.kind === 'split' ? tree.root.second.id : tree.root.id; tree = splitLeaf(tree, target, legacy.dock === 'bottom' ? 'column' : 'row', 'after', legacy.splitTab as PaneId) }
  return legacy.splitRatio !== undefined && tree.root.kind === 'split' ? resizeSplit(tree, tree.root.id, legacy.splitRatio) : tree
}
const makePreset = (id: string, label: string, root: PaneNode): PanePresetSpec => ({ id, label, tree: { version: 2, root, floats: [], maximizedLeafId: null, activePreset: id } })
export const BUILT_IN_PANE_PRESETS: readonly PanePresetSpec[] = [
  makePreset('focus_dual', '双栏专注', split('preset_focus', 'row', 0.6, leaf('chat'), leaf('workspace'))),
  makePreset('tri_workbench', '三栏工坊', split('preset_tri', 'row', 0.5, leaf('chat'), split('preset_tri_right', 'column', 0.5, leaf('workspace'), leaf('plan')))),
  makePreset('quad_command', '四格指挥舱', split('preset_quad', 'row', 0.5, split('preset_quad_left', 'column', 0.5, leaf('chat'), leaf('plan')), split('preset_quad_right', 'column', 0.5, leaf('workspace'), leaf('inspector')))),
  makePreset('bottom_console', '底部终端', split('preset_bottom', 'column', 0.7, leaf('chat'), leaf('stage'))),
]
export function getBuiltInPanePreset(id: string): PanePresetSpec | undefined { const found = BUILT_IN_PANE_PRESETS.find((x) => x.id === id); return found ? structuredClone(found) : undefined }
export function validatePanePreset(value: unknown): value is PanePresetSpec { const p = value as PanePresetSpec; return !!p && typeof p.id === 'string' && /^[a-z0-9_-]{1,48}$/.test(p.id) && typeof p.label === 'string' && p.tree?.version === 2 && !!p.tree.root }
export function serializePanePreset(value: PanePresetSpec): string { if (!validatePanePreset(value)) throw new Error('Invalid pane preset'); return JSON.stringify(value) }
export function parsePanePreset(raw: string): PanePresetSpec | null { try { const value = JSON.parse(raw) as unknown; return validatePanePreset(value) ? value : null } catch { return null } }
