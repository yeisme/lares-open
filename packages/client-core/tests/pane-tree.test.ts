import { describe, expect, test } from 'bun:test'
import { closePane, createDefaultPaneTree, detachToFloat, findLeafByPane, migrateLegacyPaneLayout, movePaneToDropZone, redockFloat, resizeSplit, splitLeaf } from '../src/pane-tree'

describe('pane tree engine', () => {
  test('splits, moves and prunes immutably', () => {
    const initial = createDefaultPaneTree()
    const split = splitLeaf(initial, 'leaf_chat', 'row', 'after', 'workspace')
    expect(initial.root.kind).toBe('leaf')
    expect(split.root.kind).toBe('split')
    const moved = movePaneToDropZone(split, 'workspace', 'leaf_chat', 'center')
    expect(findLeafByPane(moved.root, 'workspace')?.activeTab).toBe('workspace')
    expect(closePane(moved, 'workspace').root).toEqual(initial.root)
  })
  test('clamps ratios, floats and redocks', () => {
    const split = splitLeaf(createDefaultPaneTree(), 'leaf_chat', 'row', 'after', 'workspace')
    const resized = resizeSplit(split, 'split_leaf_chat_workspace', 99)
    expect(resized.root.kind === 'split' && resized.root.ratio).toBe(0.85)
    const floated = detachToFloat(resized, 'workspace', { x: 1, y: 2, w: 300, h: 200 })
    expect(floated.floats).toHaveLength(1)
    const redocked = redockFloat(floated, 'workspace', 'leaf_chat', 'right')
    expect(redocked.floats).toHaveLength(0)
    expect(findLeafByPane(redocked.root, 'workspace')).not.toBeNull()
    expect(redockFloat(floated, 'workspace', 'leaf_chat', 'center').root).toEqual({ kind: 'leaf', id: 'leaf_chat', tabs: ['chat', 'plan', 'workspace'], activeTab: 'workspace' })
  })
  test('keeps every generated leaf and split id unique across repeated splits', () => {
    let tree = { ...createDefaultPaneTree(), root: { kind: 'split' as const, id: 'split_leaf_chat_workspace', direction: 'row' as const, ratio: 0.5, first: createDefaultPaneTree().root, second: { kind: 'leaf' as const, id: 'leaf_inspector', tabs: ['inspector' as const], activeTab: 'inspector' as const } } }
    tree = splitLeaf(tree, 'leaf_chat', 'row', 'after', 'workspace')
    const ids: string[] = []
    const visit = (node: typeof tree.root): void => { ids.push(node.id); if (node.kind === 'split') { visit(node.first); visit(node.second) } }
    visit(tree.root)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain('split_leaf_chat_workspace')
    expect(ids).toContain('split_leaf_chat_workspace_2')
    expect(ids).toContain('leaf_workspace')
  })
  test('migrates legacy tab ordering and bottom split', () => {
    const tree = migrateLegacyPaneLayout({ dock: 'bottom', splitSecondary: true, secondaryTab: 'workspace', tabOrder: ['chat', 'plan'], splitRatio: 0.1 })
    expect(tree.version).toBe(2)
    expect(tree.root.kind).toBe('split')
    expect(tree.root.kind === 'split' && tree.root.ratio).toBe(0.15)
  })
})
