import * as React from 'react'
import { Popover as PopoverPrimitive } from 'radix-ui'
import {
  ActivityIcon,
  AlertCircleIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  CircleIcon,
  ClockIcon,
  SearchIcon,
  WifiOffIcon,
} from 'lucide-react'
import { DISABLED_STATE, FOCUS_RING, HOVER_SURFACE, TRANSITION_FAST, cn } from './primitives'

/**
 * 富下拉选择器（基于 radix-ui Popover，彻底替代原生灰色 <select>）：
 * - RichSelect：声明式 `options` API，支持状态图标/语义色点、图标、副标题备注、徽章、分组与实时搜索过滤；
 * - Select：向后兼容原有 `<Select><option>...</option></Select>` 与 `onChange` 签名，同时支持直接传 `options`；
 * - 视觉：暗色 1px 顶部内高光、同心圆角（外 rounded-float / 内 rounded-md）、零硬编码 hex、零裸 CSS；
 * - 交互：完整键盘导航（↑/↓/Home/End/Enter/Esc）、选项超过 8 项或 `searchable={true}` 自动启用顶部搜索框。
 */

export type RichSelectStatus = 'running' | 'waiting' | 'done' | 'idle' | 'blocked' | 'offline'

export interface RichSelectOption {
  value: string
  label: string
  /** 副标题 / 备注（如 Agent 正在做什么、主机名、分支等） */
  description?: string
  icon?: React.ReactNode
  status?: RichSelectStatus
  badge?: string
  group?: string
  disabled?: boolean
  keywords?: string[]
}

const VARIANT = {
  pill: `rounded-md bg-muted ${HOVER_SURFACE}`,
  field: `rounded-md border border-hairline bg-surface-sunken ${HOVER_SURFACE}`,
  ghost: `rounded-md bg-transparent ${HOVER_SURFACE}`,
} as const

const SIZE = {
  sm: 'h-7 px-2.5 text-xs max-[820px]:h-11',
  md: 'h-8 px-3 text-xs max-[820px]:h-11',
} as const

const STATUS_META: Record<
  RichSelectStatus,
  { dotClass: string; textClass: string; label: string; Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }> }
> = {
  running: { dotClass: 'bg-success', textClass: 'text-success', label: '运行中', Icon: ActivityIcon },
  waiting: { dotClass: 'bg-warning', textClass: 'text-warning', label: '等待中', Icon: ClockIcon },
  done: { dotClass: 'bg-success', textClass: 'text-success', label: '已完成', Icon: CheckCircle2Icon },
  idle: { dotClass: 'bg-muted-foreground/50', textClass: 'text-muted-foreground', label: '空闲', Icon: CircleIcon },
  blocked: { dotClass: 'bg-destructive', textClass: 'text-destructive', label: '受阻', Icon: AlertCircleIcon },
  offline: { dotClass: 'bg-muted-foreground/30', textClass: 'text-muted-foreground/60', label: '离线', Icon: WifiOffIcon },
}

const VALID_STATUSES = new Set<string>(['running', 'waiting', 'done', 'idle', 'blocked', 'offline'])

function StatusIndicator({ status, compact = false }: { status: RichSelectStatus; compact?: boolean }) {
  const meta = STATUS_META[status]
  const Icon = meta.Icon
  return (
    <span
      data-select-status={status}
      title={meta.label}
      className={cn('inline-flex shrink-0 items-center gap-1', meta.textClass)}
    >
      <span aria-hidden="true" className={cn('size-1.5 rounded-full', meta.dotClass)} />
      {compact ? null : <Icon aria-hidden className="size-3 shrink-0" />}
    </span>
  )
}

export interface RichSelectProps {
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  options: readonly RichSelectOption[]
  placeholder?: string
  variant?: keyof typeof VARIANT
  size?: keyof typeof SIZE
  /** 选中项左侧的装饰（如 Bot 头像 / 图标） */
  leading?: React.ReactNode
  /** 默认选项数 > 8 时自动开启搜索；显式传入布尔值可强制开启或关闭 */
  searchable?: boolean
  searchPlaceholder?: string
  emptyText?: string
  disabled?: boolean
  id?: string
  name?: string
  title?: string
  autoFocus?: boolean
  'aria-label'?: string
  'aria-labelledby'?: string
  'data-blocked'?: string
  'data-testid'?: string
  className?: string
  contentClassName?: string
  onKeyDown?: React.KeyboardEventHandler<HTMLButtonElement>
  onBlur?: React.FocusEventHandler<HTMLButtonElement>
}

function normalizeText(value: React.ReactNode): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(normalizeText).join('')
  if (React.isValidElement<{ children?: React.ReactNode }>(value)) return normalizeText(value.props.children)
  return ''
}

function parseChildrenToOptions(children: React.ReactNode, group?: string): RichSelectOption[] {
  const result: RichSelectOption[] = []
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return
    if (child.type === React.Fragment) {
      const fragProps = child.props as { children?: React.ReactNode }
      result.push(...parseChildrenToOptions(fragProps.children, group))
      return
    }
    if (child.type === 'optgroup') {
      const ogProps = child.props as { label?: string; children?: React.ReactNode; disabled?: boolean }
      const nested = parseChildrenToOptions(ogProps.children, ogProps.label ?? group)
      if (ogProps.disabled) {
        result.push(...nested.map((o) => ({ ...o, disabled: true })))
      } else {
        result.push(...nested)
      }
      return
    }
    if (child.type === 'option') {
      const optProps = child.props as React.OptionHTMLAttributes<HTMLOptionElement> & {
        'data-description'?: string
        'data-status'?: string
        'data-badge'?: string
      }
      const label = normalizeText(optProps.children) || String(optProps.value ?? '')
      const value = optProps.value !== undefined ? String(optProps.value) : label
      const rawStatus = optProps['data-status']
      const status = rawStatus && VALID_STATUSES.has(rawStatus) ? (rawStatus as RichSelectStatus) : undefined
      result.push({
        value,
        label,
        description: optProps['data-description'],
        status,
        badge: optProps['data-badge'],
        group,
        disabled: Boolean(optProps.disabled),
      })
    }
  })
  return result
}

export const RichSelect = React.forwardRef<HTMLButtonElement, RichSelectProps>(function RichSelect(
  {
    value,
    defaultValue,
    onValueChange,
    options,
    placeholder = '请选择…',
    variant = 'field',
    size = 'md',
    leading,
    searchable,
    searchPlaceholder = '搜索选项…',
    emptyText = '没有匹配项',
    disabled = false,
    id,
    name,
    title,
    autoFocus,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    'data-blocked': blockedReason,
    'data-testid': testId,
    className,
    contentClassName,
    onKeyDown,
    onBlur,
  },
  forwardedRef,
) {
  const isControlled = value !== undefined
  const [uncontrolledValue, setUncontrolledValue] = React.useState<string>(() => defaultValue ?? options[0]?.value ?? '')
  const currentValue = isControlled ? value : uncontrolledValue

  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const [activeIndex, setActiveIndex] = React.useState(0)

  const triggerRef = React.useRef<HTMLButtonElement | null>(null)
  const searchInputRef = React.useRef<HTMLInputElement | null>(null)
  const listboxId = React.useId()

  const setRefs = React.useCallback(
    (node: HTMLButtonElement | null) => {
      triggerRef.current = node
      if (typeof forwardedRef === 'function') {
        forwardedRef(node)
      } else if (forwardedRef) {
        forwardedRef.current = node
      }
    },
    [forwardedRef],
  )

  const showSearch = searchable ?? options.length > 8

  const filteredOptions = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return options
    return options.filter((opt) => {
      if (opt.label.toLowerCase().includes(q)) return true
      if (opt.value.toLowerCase().includes(q)) return true
      if (opt.description?.toLowerCase().includes(q)) return true
      if (opt.group?.toLowerCase().includes(q)) return true
      if (opt.badge?.toLowerCase().includes(q)) return true
      if (opt.keywords?.some((kw) => kw.toLowerCase().includes(q))) return true
      return false
    })
  }, [options, query])

  const selectedOption = React.useMemo(
    () => options.find((opt) => opt.value === currentValue),
    [options, currentValue],
  )

  const commitValue = React.useCallback(
    (nextValue: string) => {
      if (!isControlled) setUncontrolledValue(nextValue)
      onValueChange?.(nextValue)
      setOpen(false)
      setQuery('')
    },
    [isControlled, onValueChange],
  )

  const commitValueRef = React.useRef(commitValue)
  commitValueRef.current = commitValue

  // 兼容旧测试里对 Select 触发器调用 fireEvent.change(el, { target: { value } })
  React.useEffect(() => {
    const el = triggerRef.current
    if (!el) return
    const handleNativeChange = (event: Event) => {
      const target = event.target as HTMLButtonElement | null
      if (!target) return
      const next = target.value
      if (typeof next === 'string') {
        commitValueRef.current(next)
      }
    }
    el.addEventListener('change', handleNativeChange)
    return () => el.removeEventListener('change', handleNativeChange)
  }, [])

  // 打开时定位到当前选中项（或第一个可选中项）
  React.useEffect(() => {
    if (!open) return
    const selectedIdx = filteredOptions.findIndex((o) => o.value === currentValue && !o.disabled)
    if (selectedIdx >= 0) {
      setActiveIndex(selectedIdx)
    } else {
      const firstEnabled = filteredOptions.findIndex((o) => !o.disabled)
      setActiveIndex(firstEnabled >= 0 ? firstEnabled : 0)
    }
  }, [open, currentValue, filteredOptions])

  // 打开且带搜索框时聚焦搜索输入框
  React.useEffect(() => {
    if (!open || !showSearch) return
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [open, showSearch])

  const moveActive = React.useCallback(
    (delta: number) => {
      if (filteredOptions.length === 0) return
      let idx = activeIndex
      for (let step = 0; step < filteredOptions.length; step++) {
        idx = (idx + delta + filteredOptions.length) % filteredOptions.length
        if (!filteredOptions[idx]?.disabled) {
          setActiveIndex(idx)
          return
        }
      }
    },
    [activeIndex, filteredOptions],
  )

  const jumpEdge = React.useCallback(
    (edge: 'first' | 'last') => {
      if (filteredOptions.length === 0) return
      if (edge === 'first') {
        const idx = filteredOptions.findIndex((o) => !o.disabled)
        if (idx >= 0) setActiveIndex(idx)
      } else {
        for (let i = filteredOptions.length - 1; i >= 0; i--) {
          if (!filteredOptions[i]?.disabled) {
            setActiveIndex(i)
            return
          }
        }
      }
    },
    [filteredOptions],
  )

  const handleListKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      moveActive(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      moveActive(-1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      jumpEdge('first')
    } else if (e.key === 'End') {
      e.preventDefault()
      jumpEdge('last')
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const opt = filteredOptions[activeIndex]
      if (opt && !opt.disabled) {
        commitValue(opt.value)
        triggerRef.current?.focus()
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      setQuery('')
      triggerRef.current?.focus()
    }
  }

  const handleTriggerKeyDown: React.KeyboardEventHandler<HTMLButtonElement> = (e) => {
    onKeyDown?.(e)
    if (e.defaultPrevented || disabled) return
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      setOpen(true)
    }
  }

  // 将 filteredOptions 按 group 顺序分段渲染（保留原始顺序）
  const groupedSections = React.useMemo(() => {
    const sections: Array<{ group?: string; items: Array<{ option: RichSelectOption; flatIndex: number }> }> = []
    filteredOptions.forEach((option, flatIndex) => {
      const last = sections[sections.length - 1]
      if (last && last.group === option.group) {
        last.items.push({ option, flatIndex })
      } else {
        sections.push({ group: option.group, items: [{ option, flatIndex }] })
      }
    })
    return sections
  }, [filteredOptions])

  const activeOption = filteredOptions[activeIndex]

  return (
    <PopoverPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (disabled) return
        setOpen(next)
        if (!next) setQuery('')
      }}
    >
      <PopoverPrimitive.Trigger asChild>
        <button
          ref={setRefs}
          type="button"
          role="combobox"
          id={id}
          name={name}
          value={currentValue}
          title={title}
          autoFocus={autoFocus}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-expanded={open}
          aria-controls={open ? listboxId : undefined}
          aria-haspopup="listbox"
          data-blocked={blockedReason}
          data-testid={testId}
          data-select-variant={variant}
          data-value={currentValue}
          onKeyDown={handleTriggerKeyDown}
          onBlur={onBlur}
          className={cn(
            `relative inline-flex min-w-0 cursor-pointer items-center justify-between gap-2 text-left text-foreground ${TRANSITION_FAST} ${FOCUS_RING} ${DISABLED_STATE}`,
            VARIANT[variant],
            SIZE[size],
            className,
          )}
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            {leading ? <span className="flex shrink-0 items-center">{leading}</span> : null}
            {selectedOption?.status ? <StatusIndicator status={selectedOption.status} compact /> : null}
            {selectedOption?.icon ? <span className="flex shrink-0 items-center text-muted-foreground">{selectedOption.icon}</span> : null}
            <span className={cn('truncate', !selectedOption && 'text-muted-foreground')}>
              {selectedOption ? selectedOption.label : placeholder}
            </span>
            {selectedOption?.badge ? (
              <span className="shrink-0 rounded-sm border border-hairline bg-control px-1.5 py-0.5 text-[10px] leading-none font-medium text-muted-foreground">
                {selectedOption.badge}
              </span>
            ) : null}
          </span>
          <ChevronDownIcon
            aria-hidden="true"
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform duration-(--motion-fast) ease-(--ease-spring) motion-reduce:transition-none',
              open && 'rotate-180',
            )}
          />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          data-esc-owner
          data-testid={testId ? `${testId}-content` : 'rich-select-content'}
          onEscapeKeyDown={(e) => {
            e.stopPropagation()
            setOpen(false)
            setQuery('')
          }}
          onKeyDown={handleListKeyDown}
          className={cn(
            'z-50 min-w-[var(--radix-popover-trigger-width)] max-w-80 overflow-hidden rounded-float bg-card p-1 text-foreground shadow-lift ring-1 ring-border dark:shadow-[inset_0_1px_0_0_var(--border)] focus:outline-none',
            contentClassName,
          )}
        >
          {showSearch ? (
            <div className="mb-1 flex items-center gap-1.5 rounded-md border border-hairline bg-surface-sunken px-2 py-1">
              <SearchIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                data-testid={testId ? `${testId}-search` : 'rich-select-search'}
                className="w-full min-w-0 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
              />
            </div>
          ) : null}
          <div
            id={listboxId}
            role="listbox"
            tabIndex={showSearch ? -1 : 0}
            aria-label={ariaLabel ?? placeholder}
            aria-activedescendant={activeOption ? `${listboxId}-opt-${activeIndex}` : undefined}
            className="max-h-64 overflow-y-auto overscroll-contain focus:outline-none"
          >
            {groupedSections.length === 0 ? (
              <div className="px-2.5 py-4 text-center text-xs text-muted-foreground" data-testid={testId ? `${testId}-empty` : 'rich-select-empty'}>
                {emptyText}
              </div>
            ) : (
              groupedSections.map((section, sIdx) => (
                <div key={`${section.group ?? 'ungrouped'}-${sIdx}`} role={section.group ? 'group' : undefined} aria-label={section.group}>
                  {section.group ? (
                    <div
                      data-select-group={section.group}
                      className={cn(
                        'px-2 py-1 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase',
                        sIdx > 0 && 'mt-1 border-t border-hairline pt-1.5',
                      )}
                    >
                      {section.group}
                    </div>
                  ) : null}
                  {section.items.map(({ option, flatIndex }) => {
                    const isSelected = option.value === currentValue
                    const isActive = flatIndex === activeIndex
                    return (
                      <button
                        key={option.value}
                        id={`${listboxId}-opt-${flatIndex}`}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        disabled={option.disabled}
                        data-value={option.value}
                        data-highlighted={isActive ? 'true' : undefined}
                        onMouseEnter={() => {
                          if (!option.disabled) setActiveIndex(flatIndex)
                        }}
                        onClick={() => {
                          if (option.disabled) return
                          commitValue(option.value)
                          triggerRef.current?.focus()
                        }}
                        className={cn(
                          'flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-[background-color,color] duration-(--motion-fast) ease-(--ease-spring) focus:outline-none motion-reduce:transition-none',
                          DISABLED_STATE,
                          isActive ? 'bg-control-hover text-foreground' : 'text-foreground/90 hover:bg-control-hover',
                          isSelected && 'font-medium text-foreground',
                        )}
                      >
                        {option.status ? <StatusIndicator status={option.status} /> : null}
                        {option.icon ? <span className="flex shrink-0 items-center text-muted-foreground">{option.icon}</span> : null}
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate">{option.label}</span>
                          {option.description ? (
                            <span className="truncate text-[11px] font-normal text-muted-foreground">{option.description}</span>
                          ) : null}
                        </span>
                        {option.badge ? (
                          <span className="shrink-0 rounded-sm border border-hairline bg-control px-1.5 py-0.5 text-[10px] leading-none font-medium text-muted-foreground">
                            {option.badge}
                          </span>
                        ) : null}
                        {isSelected ? <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-brand" /> : null}
                      </button>
                    )
                  })}
                </div>
              ))
            )}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
})

export type SelectProps = Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'size' | 'onKeyDown' | 'onBlur'> & {
  variant?: keyof typeof VARIANT
  size?: keyof typeof SIZE
  /** 选中项左侧的装饰（如 Bot 头像） */
  leading?: React.ReactNode
  /** 可选：直接传入 RichSelectOption 数组（优先于 children 解析） */
  options?: readonly RichSelectOption[]
  onValueChange?: (value: string) => void
  placeholder?: string
  searchable?: boolean
  searchPlaceholder?: string
  contentClassName?: string
  'data-blocked'?: string
  'data-testid'?: string
  onKeyDown?: React.KeyboardEventHandler<HTMLButtonElement>
  onBlur?: React.FocusEventHandler<HTMLButtonElement>
}

export const Select = React.forwardRef<HTMLButtonElement, SelectProps>(function Select(
  {
    variant = 'pill',
    size = 'md',
    leading,
    className,
    children,
    options: optionsProp,
    value,
    defaultValue,
    onChange,
    onValueChange,
    disabled,
    id,
    name,
    title,
    autoFocus,
    placeholder,
    searchable,
    searchPlaceholder,
    contentClassName,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    'data-blocked': blockedReason,
    'data-testid': testId,
    onKeyDown,
    onBlur,
  },
  ref,
) {
  const parsedOptions = React.useMemo(
    () => (optionsProp ? optionsProp : parseChildrenToOptions(children)),
    [optionsProp, children],
  )

  const stringValue = value !== undefined && value !== null ? String(value) : undefined
  const stringDefaultValue = defaultValue !== undefined && defaultValue !== null ? String(defaultValue) : undefined

  const handleValueChange = React.useCallback(
    (nextValue: string) => {
      onValueChange?.(nextValue)
      if (onChange) {
        const synthetic = {
          target: { value: nextValue, name: name ?? '' },
          currentTarget: { value: nextValue, name: name ?? '' },
        } as unknown as React.ChangeEvent<HTMLSelectElement>
        onChange(synthetic)
      }
    },
    [onChange, onValueChange, name],
  )

  return (
    <RichSelect
      ref={ref}
      variant={variant}
      size={size}
      leading={leading}
      options={parsedOptions}
      value={stringValue}
      defaultValue={stringDefaultValue}
      onValueChange={handleValueChange}
      disabled={disabled}
      id={id}
      name={name}
      title={title}
      autoFocus={autoFocus}
      placeholder={placeholder}
      searchable={searchable}
      searchPlaceholder={searchPlaceholder}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      data-blocked={blockedReason}
      data-testid={testId}
      className={className}
      contentClassName={contentClassName}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
    />
  )
})
