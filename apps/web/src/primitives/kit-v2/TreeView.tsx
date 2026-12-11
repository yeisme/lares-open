import { ChevronDown, ChevronRight } from 'lucide-react'
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

export interface TreeNode {
  id: string
  label: string
  icon?: ReactNode
  badge?: string | number
  disabled?: boolean
  children?: TreeNode[]
}

export interface TreeViewProps {
  nodes: TreeNode[]
  selectedId?: string
  defaultSelectedId?: string
  onSelect?: (node: TreeNode) => void
  expandedIds?: string[]
  defaultExpandedIds?: string[]
  onExpandedChange?: (ids: string[]) => void
  searchQuery?: string
  ariaLabel?: string
  className?: string
}

interface FlatTreeEntry {
  node: TreeNode
  level: number
  parentId: string | null
  hasChildren: boolean
  isExpanded: boolean
}

function collectAncestorMatches(
  nodes: TreeNode[],
  query: string,
  expandedSet: Set<string>,
): boolean {
  let anyMatch = false
  const lower = query.toLowerCase()
  for (const node of nodes) {
    const selfMatch = node.label.toLowerCase().includes(lower)
    const childMatch = node.children ? collectAncestorMatches(node.children, query, expandedSet) : false
    if (childMatch) {
      expandedSet.add(node.id)
    }
    if (selfMatch || childMatch) anyMatch = true
  }
  return anyMatch
}

function flattenVisible(
  nodes: TreeNode[],
  expandedSet: Set<string>,
  level = 1,
  parentId: string | null = null,
  acc: FlatTreeEntry[] = [],
): FlatTreeEntry[] {
  for (const node of nodes) {
    const hasChildren = Boolean(node.children && node.children.length > 0)
    const isExpanded = hasChildren && expandedSet.has(node.id)
    acc.push({ node, level, parentId, hasChildren, isExpanded })
    if (hasChildren && isExpanded && node.children) {
      flattenVisible(node.children, expandedSet, level + 1, node.id, acc)
    }
  }
  return acc
}

function HighlightedLabel({ text, query }: { text: string; query: string }) {
  const trimmed = query.trim()
  if (!trimmed) return <>{text}</>
  const idx = text.toLowerCase().indexOf(trimmed.toLowerCase())
  if (idx === -1) return <>{text}</>
  const before = text.slice(0, idx)
  const match = text.slice(idx, idx + trimmed.length)
  const after = text.slice(idx + trimmed.length)
  return (
    <>
      {before}
      <mark className="rounded-xs bg-brand-soft px-0.5 text-brand">{match}</mark>
      {after}
    </>
  )
}

export function TreeView({
  nodes,
  selectedId,
  defaultSelectedId,
  onSelect,
  expandedIds,
  defaultExpandedIds = [],
  onExpandedChange,
  searchQuery = '',
  ariaLabel = '层级树导航',
  className = '',
}: TreeViewProps) {
  const [internalSelected, setInternalSelected] = useState<string | undefined>(defaultSelectedId)
  const [internalExpanded, setInternalExpanded] = useState<string[]>(defaultExpandedIds)
  const [focusedId, setFocusedId] = useState<string | undefined>(
    defaultSelectedId ?? nodes[0]?.id,
  )
  const itemRefs = useRef<Record<string, HTMLDivElement | null>>({})

  const activeSelectedId = selectedId !== undefined ? selectedId : internalSelected
  const activeExpanded = expandedIds !== undefined ? expandedIds : internalExpanded

  const effectiveExpandedSet = useMemo(() => {
    const next = new Set(activeExpanded)
    if (searchQuery.trim()) {
      collectAncestorMatches(nodes, searchQuery.trim(), next)
    }
    return next
  }, [activeExpanded, nodes, searchQuery])

  const visibleEntries = useMemo(
    () => flattenVisible(nodes, effectiveExpandedSet),
    [nodes, effectiveExpandedSet],
  )

  const setExpanded = (nextIds: string[]) => {
    if (expandedIds === undefined) setInternalExpanded(nextIds)
    onExpandedChange?.(nextIds)
  }

  const toggleExpand = (id: string) => {
    if (effectiveExpandedSet.has(id)) {
      setExpanded(activeExpanded.filter((item) => item !== id))
    } else {
      setExpanded([...activeExpanded, id])
    }
  }

  const selectNode = (node: TreeNode) => {
    if (node.disabled) return
    if (selectedId === undefined) setInternalSelected(node.id)
    setFocusedId(node.id)
    onSelect?.(node)
  }

  const focusNodeById = (id: string) => {
    setFocusedId(id)
    itemRefs.current[id]?.focus()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>, entry: FlatTreeEntry, index: number) => {
    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault()
        const next = visibleEntries[index + 1]
        if (next) focusNodeById(next.node.id)
        break
      }
      case 'ArrowUp': {
        event.preventDefault()
        const prev = visibleEntries[index - 1]
        if (prev) focusNodeById(prev.node.id)
        break
      }
      case 'ArrowRight': {
        event.preventDefault()
        if (entry.hasChildren) {
          if (!entry.isExpanded) {
            toggleExpand(entry.node.id)
          } else if (entry.node.children?.[0]) {
            focusNodeById(entry.node.children[0].id)
          }
        }
        break
      }
      case 'ArrowLeft': {
        event.preventDefault()
        if (entry.hasChildren && entry.isExpanded) {
          toggleExpand(entry.node.id)
        } else if (entry.parentId) {
          focusNodeById(entry.parentId)
        }
        break
      }
      case 'Home': {
        event.preventDefault()
        if (visibleEntries[0]) focusNodeById(visibleEntries[0].node.id)
        break
      }
      case 'End': {
        event.preventDefault()
        const last = visibleEntries[visibleEntries.length - 1]
        if (last) focusNodeById(last.node.id)
        break
      }
      case 'Enter':
      case ' ': {
        event.preventDefault()
        selectNode(entry.node)
        if (entry.hasChildren) toggleExpand(entry.node.id)
        break
      }
      default:
        break
    }
  }

  const activeFocusId =
    focusedId && visibleEntries.some((entry) => entry.node.id === focusedId)
      ? focusedId
      : visibleEntries[0]?.node.id

  return (
    <div
      role="tree"
      aria-label={ariaLabel}
      data-testid="kit-tree-view"
      className={`space-y-0.5 text-xs ${className}`}
    >
      {visibleEntries.map((entry, index) => {
        const isSelected = entry.node.id === activeSelectedId
        const isFocusable = entry.node.id === activeFocusId

        return (
          <div
            key={entry.node.id}
            ref={(el) => {
              itemRefs.current[entry.node.id] = el
            }}
            role="treeitem"
            aria-level={entry.level}
            aria-selected={isSelected}
            aria-expanded={entry.hasChildren ? entry.isExpanded : undefined}
            aria-disabled={entry.node.disabled || undefined}
            tabIndex={isFocusable ? 0 : -1}
            data-node-id={entry.node.id}
            onClick={() => {
              selectNode(entry.node)
              if (entry.hasChildren) toggleExpand(entry.node.id)
            }}
            onKeyDown={(event) => handleKeyDown(event, entry, index)}
            style={{ paddingLeft: `${(entry.level - 1) * 16 + 8}px` }}
            className={`flex cursor-pointer items-center gap-1.5 rounded-md py-1.5 pr-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none ${
              isSelected
                ? 'bg-selected font-medium text-foreground'
                : 'text-foreground/90 hover:bg-control-hover'
            } ${entry.node.disabled ? 'cursor-not-allowed opacity-45' : ''}`}
          >
            <span className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground">
              {entry.hasChildren ? (
                entry.isExpanded ? (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                )
              ) : null}
            </span>
            {entry.node.icon ? <span className="shrink-0 text-muted-foreground">{entry.node.icon}</span> : null}
            <span className="min-w-0 flex-1 truncate">
              <HighlightedLabel text={entry.node.label} query={searchQuery} />
            </span>
            {entry.node.badge !== undefined ? (
              <span className="rounded-full bg-control px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
                {entry.node.badge}
              </span>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
