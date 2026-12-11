import { RotateCcw, Search } from 'lucide-react'

export interface FilterFacet {
  id: string
  label: string
  count?: number
}

export interface SortOption {
  id: string
  label: string
}

export interface FilterBarProps {
  search: string
  onSearchChange: (value: string) => void
  searchPlaceholder?: string
  facets?: FilterFacet[]
  selectedFacets?: string[]
  onToggleFacet?: (id: string) => void
  sortOptions?: SortOption[]
  sortBy?: string
  onSortChange?: (id: string) => void
  onReset?: () => void
  resetLabel?: string
  className?: string
}

export function FilterBar({
  search,
  onSearchChange,
  searchPlaceholder = '搜索名称、路径或关键字...',
  facets = [],
  selectedFacets = [],
  onToggleFacet,
  sortOptions = [],
  sortBy,
  onSortChange,
  onReset,
  resetLabel = '清除筛选',
  className = '',
}: FilterBarProps) {
  const activeCount = (search.trim() ? 1 : 0) + selectedFacets.length

  const handleReset = () => {
    if (onReset) {
      onReset()
    } else {
      onSearchChange('')
    }
  }

  return (
    <div
      data-testid="kit-filter-bar"
      className={`flex flex-wrap items-center gap-2 rounded-lg border border-hairline bg-card p-2.5 ${className}`}
    >
      <div className="relative min-w-48 flex-1">
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <input
          type="search"
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder={searchPlaceholder}
          aria-label="筛选搜索"
          className="h-8 w-full rounded-md border border-hairline bg-surface-sunken pr-2.5 pl-8 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>

      {facets.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="分面筛选">
          {facets.map((facet) => {
            const active = selectedFacets.includes(facet.id)
            return (
              <button
                key={facet.id}
                type="button"
                aria-pressed={active}
                onClick={() => onToggleFacet?.(facet.id)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none ${
                  active
                    ? 'border-brand/40 bg-brand-soft text-brand'
                    : 'border-hairline bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'
                }`}
              >
                <span>{facet.label}</span>
                {facet.count !== undefined ? (
                  <span className="tabular-nums opacity-75">{facet.count}</span>
                ) : null}
              </button>
            )
          })}
        </div>
      ) : null}

      {sortOptions.length > 0 && onSortChange ? (
        <select
          aria-label="排序方式"
          value={sortBy ?? sortOptions[0]?.id}
          onChange={(event) => onSortChange(event.target.value)}
          className="h-8 rounded-md border border-hairline bg-surface-sunken px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {sortOptions.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      ) : null}

      {activeCount > 0 ? (
        <div className="flex items-center gap-1.5">
          <span
            data-testid="filter-active-count"
            className="inline-flex h-6 items-center rounded-full bg-brand-soft px-2 text-[11px] font-semibold tabular-nums text-brand"
          >
            {activeCount} 项生效
          </span>
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex h-8 items-center gap-1 rounded-md bg-control px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            <span>{resetLabel}</span>
          </button>
        </div>
      ) : null}
    </div>
  )
}
