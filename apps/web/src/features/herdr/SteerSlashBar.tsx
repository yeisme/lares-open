import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { ChevronDown, ChevronUp, CornerDownLeft, Send, Slash } from 'lucide-react'

/**
 * Quick slash commands offered in the session steer bar. Each chip inserts the literal
 * command token so the receiving agent runtime interprets it natively — Lares never
 * parses or rewrites the command body (zero behavioral coupling to any single runtime).
 */
export const STEER_SLASH_COMMANDS = [
  { id: '/compact', hint: '压缩上下文' },
  { id: '/handoff', hint: '交接给另一运行时' },
  { id: '/btw', hint: '旁路速问' },
  { id: '/diff', hint: '查看当前改动' },
  { id: '/test', hint: '运行测试' },
] as const

export type SteerSlashCommandId = (typeof STEER_SLASH_COMMANDS)[number]['id']

export interface SteerSlashBarProps {
  value: string
  onChange: (next: string) => void
  onSubmit: (text: string) => void
  /** Disables submission while a reply is in flight. */
  pending?: boolean
  /** When true the agent is blocked on an interactive choice; free text is refused. */
  blocked?: boolean
  blockedPlaceholder?: string
  placeholder?: string
  /** Name for the text input so parent forms can still read it via `elements.namedItem`. */
  inputName?: string
  autoFocus?: boolean
}

/** Returns the slash command token at the start of the draft, or null when the draft isn't a slash command. */
export function activeSlashToken(value: string): string | null {
  const match = /^\/([a-z]*)$/i.exec(value)
  return match ? `/${match[1]}` : null
}

/** Commands whose id starts with the typed token (case-insensitive). Empty when the token is complete. */
export function matchSlashCommands(token: string): typeof STEER_SLASH_COMMANDS[number][] {
  return STEER_SLASH_COMMANDS.filter((cmd) => cmd.id.startsWith(token.toLowerCase()))
}

export function SteerSlashBar({
  value,
  onChange,
  onSubmit,
  pending = false,
  blocked = false,
  blockedPlaceholder = '当前会话阻塞在交互选项，请先使用上方 1 / 2 / 3 / Esc 回复...',
  placeholder = '向该 Herdr 会话发送指令，输入 / 唤起快捷命令...',
  inputName = 'herdrReplyText',
  autoFocus = false,
}: SteerSlashBarProps) {
  const [highlight, setHighlight] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [focusedChip, setFocusedChip] = useState<SteerSlashCommandId | null>(null)

  const token = activeSlashToken(value)
  const suggestions = useMemo(() => (token ? matchSlashCommands(token) : []), [token])
  const autocompleteOpen = token !== null && suggestions.length > 0

  // Keep the highlighted suggestion in range whenever the suggestion list changes.
  useEffect(() => {
    setHighlight(0)
  }, [token])

  const submit = (raw?: string) => {
    // Prefer the live DOM value at submit time: a submit event can fire before React has
    // re-rendered this controlled input with the latest `value` prop (e.g. programmatic
    // fireEvent.submit right after fireEvent.change), so props alone can be one frame stale.
    const source = raw ?? inputRef.current?.value ?? value
    const trimmed = source.trim()
    if (!trimmed || pending) return
    onSubmit(trimmed)
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const formEl = event.currentTarget
    const named = formEl.elements.namedItem(inputName)
    submit(named instanceof HTMLInputElement ? named.value : undefined)
  }

  const handleChipClick = (id: SteerSlashCommandId) => {
    onChange(id === '/btw' ? '/btw ' : `${id} `)
    inputRef.current?.focus()
  }

  const acceptSuggestion = (id: SteerSlashCommandId) => {
    onChange(`${id} `)
    setFocusedChip(id)
    inputRef.current?.focus()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!autocompleteOpen) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setHighlight((prev) => (prev + 1) % suggestions.length)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setHighlight((prev) => (prev - 1 + suggestions.length) % suggestions.length)
      return
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      // Accept the highlighted completion instead of submitting a partial "/co".
      event.preventDefault()
      acceptSuggestion(suggestions[highlight].id)
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      // Dismiss the popover by committing the typed token; a second Escape is left to the page.
      onChange(`${value} `)
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-hairline bg-card p-2.5 shadow-hud-composer">
      <div
        data-testid="herdr-slash-chips"
        role="toolbar"
        aria-label="快捷斜杠命令"
        className="flex flex-wrap items-center gap-1"
      >
        <span className="inline-flex items-center gap-1 pr-1 text-[11px] text-muted-foreground">
          <Slash className="h-3 w-3" aria-hidden="true" />
          <span>快捷</span>
        </span>
        {STEER_SLASH_COMMANDS.map((cmd) => {
          const active = focusedChip === cmd.id
          return (
            <button
              key={cmd.id}
              type="button"
              data-testid={`herdr-slash-chip-${cmd.id.slice(1)}`}
              aria-pressed={active}
              title={cmd.hint}
              onClick={() => handleChipClick(cmd.id)}
              className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 font-mono text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                active
                  ? 'border-brand/50 bg-brand-soft text-brand'
                  : 'border-hairline bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'
              }`}
            >
              <span>{cmd.id}</span>
            </button>
          )
        })}
      </div>

      <form
        data-testid="herdr-text-reply-form"
        onSubmit={handleSubmit}
        className="flex items-center gap-2"
      >
        <div className="relative min-w-0 flex-1">
          <input
            ref={inputRef}
            type="text"
            name={inputName}
            data-testid="herdr-text-reply-input"
            data-autocomplete-open={autocompleteOpen ? 'true' : 'false'}
            aria-label="向会话发送指令"
            aria-autocomplete={autocompleteOpen ? 'list' : 'none'}
            aria-expanded={autocompleteOpen}
            aria-controls="herdr-slash-suggestions"
            autoFocus={autoFocus}
            value={value}
            disabled={pending}
            onChange={(e) => {
              setFocusedChip(null)
              onChange(e.target.value)
            }}
            onKeyDown={handleKeyDown}
            placeholder={blocked ? blockedPlaceholder : placeholder}
            className="h-8 w-full rounded-md border border-hairline bg-surface-sunken px-3 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          />

          {autocompleteOpen ? (
            <ul
              id="herdr-slash-suggestions"
              role="listbox"
              data-testid="herdr-slash-suggestions"
              aria-label="斜杠命令补全"
              className="absolute inset-x-0 bottom-full z-20 mb-1 overflow-hidden rounded-md border border-hairline bg-card p-1 shadow-hud-lift"
            >
              {suggestions.map((cmd, idx) => {
                const selected = idx === highlight
                return (
                  <li key={cmd.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-testid={`herdr-slash-suggestion-${cmd.id.slice(1)}`}
                      // mousedown fires before the input blurs, so the suggestion wins focus-wise
                      onMouseDown={(e) => {
                        e.preventDefault()
                        acceptSuggestion(cmd.id)
                      }}
                      onMouseEnter={() => setHighlight(idx)}
                      className={`flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                        selected ? 'bg-selected text-foreground' : 'text-foreground hover:bg-control-hover'
                      }`}
                    >
                      <span className="font-mono font-medium">{cmd.id}</span>
                      <span className="text-[11px] text-muted-foreground">{cmd.hint}</span>
                    </button>
                  </li>
                )
              })}
              <li
                aria-hidden="true"
                className="flex items-center gap-2 border-t border-hairline px-2 pt-1 font-mono text-[10px] text-muted-foreground"
              >
                <CornerDownLeft className="h-3 w-3" aria-hidden="true" />
                <span>补全</span>
                <ChevronUp className="h-3 w-3" aria-hidden="true" />
                <ChevronDown className="h-3 w-3" aria-hidden="true" />
                <span>选择</span>
                <span>Esc 关闭</span>
              </li>
            </ul>
          ) : null}
        </div>

        <button
          type="submit"
          data-testid="herdr-text-reply-submit"
          disabled={pending || value.trim().length === 0}
          className="inline-flex h-8 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Send className="h-3.5 w-3.5" aria-hidden="true" />
          <span>发送</span>
        </button>
      </form>
    </div>
  )
}
