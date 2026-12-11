import { useMemo, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, Search, X } from 'lucide-react'

export type TableDensity = 'compact' | 'comfortable'
export type SortDirection = 'asc' | 'desc'
export type CellValue = string | number | null | undefined

export interface DataTableColumn<Row> {
  id: string
  header: string
  render?: (row: Row, index: number) => ReactNode
  /** Raw value used for sorting + filtering. Defaults to `row[column.id]`. */
  accessor?: (row: Row) => CellValue
  sortable?: boolean
  align?: 'start' | 'end'
  className?: string
}

export interface DataTableSortState {
  columnId: string
  direction: SortDirection
}

export interface DataTableProps<Row> {
  columns: readonly DataTableColumn<Row>[]
  rows: readonly Row[]
  rowKey: (row: Row, index: number) => string
  ariaLabel: string
  /** Pins a local density for this table; omitted = inherit the document density. */
  density?: TableDensity
  /** Constrains the scroll container so the sticky header actually sticks. */
  maxHeight?: string
  sortable?: boolean
  initialSort?: DataTableSortState | null
  onSortChange?: (sort: DataTableSortState | null) => void
  filterable?: boolean
  filterPlaceholder?: string
  initialFilter?: string
  emptyLabel?: string
  noMatchLabel?: string
  onRowClick?: (row: Row) => void
  /** Right-aligned slot above the table (bulk actions, export…). */
  toolbar?: ReactNode
  className?: string
  testId?: string
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function columnValue<Row>(column: DataTableColumn<Row>, row: Row): CellValue {
  if (column.accessor) return column.accessor(row)
  return (row as Record<string, CellValue>)[column.id]
}

/** Sorts a copy of `rows`; null / undefined cells always sink to the bottom. */
export function sortRows<Row>(
  rows: readonly Row[],
  columns: readonly DataTableColumn<Row>[],
  sort: DataTableSortState | null,
): Row[] {
  if (!sort) return [...rows]
  const column = columns.find((col) => col.id === sort.columnId)
  if (!column) return [...rows]
  return [...rows].sort((a, b) => {
    const left = columnValue(column, a)
    const right = columnValue(column, b)
    if (left == null && right == null) return 0
    if (left == null) return 1
    if (right == null) return -1
    const result =
      typeof left === 'number' && typeof right === 'number'
        ? left - right
        : collator.compare(String(left), String(right))
    return sort.direction === 'asc' ? result : -result
  })
}

/** Case-insensitive substring match across every column's raw value. */
export function filterRows<Row>(
  rows: readonly Row[],
  columns: readonly DataTableColumn<Row>[],
  query: string,
): Row[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...rows]
  return rows.filter((row) =>
    columns.some((column) => {
      const value = columnValue(column, row)
      return value != null && String(value).toLowerCase().includes(needle)
    }),
  )
}

/**
 * Lightweight sortable / filterable table (zero TanStack): click a header to cycle
 * asc → desc → unsorted, type to filter, density-aware row heights, sticky header.
 */
export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  ariaLabel,
  density,
  maxHeight,
  sortable = true,
  initialSort = null,
  onSortChange,
  filterable = true,
  filterPlaceholder = '过滤…',
  initialFilter = '',
  emptyLabel = '暂无数据',
  noMatchLabel = '没有匹配的行',
  onRowClick,
  toolbar,
  className = '',
  testId = 'data-table',
}: DataTableProps<Row>) {
  const [sort, setSort] = useState<DataTableSortState | null>(initialSort)
  const [filter, setFilter] = useState(initialFilter)

  const visibleRows = useMemo(
    () => sortRows(filterRows(rows, columns, filter), columns, sort),
    [rows, columns, filter, sort],
  )

  const cycleSort = (column: DataTableColumn<Row>) => {
    let next: DataTableSortState | null
    if (!sort || sort.columnId !== column.id) next = { columnId: column.id, direction: 'asc' }
    else if (sort.direction === 'asc') next = { columnId: column.id, direction: 'desc' }
    else next = null
    setSort(next)
    onSortChange?.(next)
  }

  const isFiltered = filter.trim().length > 0

  return (
    <div
      data-testid={testId}
      data-density={density}
      className={`flex min-w-0 flex-col overflow-hidden rounded-lg border border-hairline bg-card ${className}`}
    >
      {filterable || toolbar ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2">
          {filterable ? (
            <label className="relative flex min-w-0 flex-1 items-center sm:max-w-xs">
              <Search
                className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="search"
                data-testid={`${testId}-filter`}
                aria-label={filterPlaceholder}
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder={filterPlaceholder}
                className="h-control-h w-full rounded-md border border-hairline bg-control pl-7 pr-7 text-xs text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none focus:ring-1 focus:ring-ring"
              />
              {filter ? (
                <button
                  type="button"
                  data-testid={`${testId}-filter-clear`}
                  aria-label="清除过滤"
                  onClick={() => setFilter('')}
                  className="absolute right-1.5 inline-flex h-5 w-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              ) : null}
            </label>
          ) : null}
          <span data-testid={`${testId}-count`} className="font-mono text-[11px] text-muted-foreground">
            {visibleRows.length} / {rows.length}
          </span>
          {toolbar ? <div className="ml-auto flex items-center gap-2">{toolbar}</div> : null}
        </div>
      ) : null}

      <div className="min-w-0 overflow-auto" style={maxHeight ? { maxHeight } : undefined}>
        <table className="w-full border-collapse text-xs" aria-label={ariaLabel}>
          <thead data-testid={`${testId}-head`} className="sticky top-0 z-10 bg-card">
            <tr>
              {columns.map((column) => {
                const canSort = sortable && column.sortable !== false
                const ariaSort =
                  sort?.columnId === column.id
                    ? sort.direction === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : canSort
                      ? 'none'
                      : undefined
                const SortIcon =
                  sort?.columnId === column.id
                    ? sort.direction === 'asc'
                      ? ArrowUp
                      : ArrowDown
                    : ArrowUpDown
                return (
                  <th
                    key={column.id}
                    scope="col"
                    aria-sort={ariaSort}
                    data-testid={`${testId}-th-${column.id}`}
                    className={`h-row-h border-b border-hairline px-3 text-[11px] font-medium tracking-wide text-muted-foreground ${
                      column.align === 'end' ? 'text-right' : 'text-left'
                    } ${column.className ?? ''}`}
                  >
                    {canSort ? (
                      <button
                        type="button"
                        onClick={() => cycleSort(column)}
                        className={`group inline-flex h-full items-center gap-1 rounded-sm uppercase hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          ariaSort === 'none' || ariaSort === undefined ? '' : 'text-foreground'
                        }`}
                      >
                        {column.header}
                        <SortIcon
                          aria-hidden="true"
                          className={`h-3 w-3 ${
                            sort?.columnId === column.id
                              ? 'text-brand'
                              : 'text-muted-foreground opacity-60 group-hover:opacity-100'
                          }`}
                        />
                      </button>
                    ) : (
                      <span className="uppercase">{column.header}</span>
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {visibleRows.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length}
                  data-testid={`${testId}-empty`}
                  className="px-3 py-8 text-center text-xs text-muted-foreground"
                >
                  {isFiltered ? noMatchLabel : emptyLabel}
                </td>
              </tr>
            ) : (
              visibleRows.map((row, index) => (
                <tr
                  key={rowKey(row, index)}
                  data-testid={`${testId}-row-${rowKey(row, index)}`}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  className={`h-row-h border-b border-hairline last:border-b-0 hover:bg-control-hover ${
                    onRowClick ? 'cursor-pointer' : ''
                  }`}
                >
                  {columns.map((column) => (
                    <td
                      key={column.id}
                      className={`px-3 align-middle text-foreground ${
                        column.align === 'end' ? 'text-right' : 'text-left'
                      } ${column.className ?? ''}`}
                    >
                      {column.render ? column.render(row, index) : columnText(columnValue(column, row))}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function columnText(value: CellValue): string {
  return value == null ? '—' : String(value)
}
