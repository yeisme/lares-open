import { useMemo, useState } from 'react'
import { Search, Slash } from 'lucide-react'
import { CopyableCodeChip } from '../../primitives'
import { SLASH_COMMANDS } from './playbooks-mock-data'

export interface SlashCommandRegistryProps {
  className?: string
}

export function SlashCommandRegistry({ className = '' }: SlashCommandRegistryProps) {
  const [search, setSearch] = useState('')

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return SLASH_COMMANDS
    return SLASH_COMMANDS.filter(
      (cmd) =>
        cmd.command.toLowerCase().includes(q) ||
        cmd.summary.toLowerCase().includes(q) ||
        cmd.capabilityScope.toLowerCase().includes(q),
    )
  }, [search])

  return (
    <section
      data-testid="slash-command-registry"
      className={`flex flex-col gap-4 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Slash className="h-4 w-4 text-brand" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              Slash Command 注册表 ({SLASH_COMMANDS.length})
            </h2>
            <p className="text-xs text-muted-foreground">
              内置 /plan、/goal、/btw、/compact、/review、/verify 参数签名与权限域说明。
            </p>
          </div>
        </div>

        <label className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            aria-label="搜索 Slash Command"
            data-testid="slash-search-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索 /plan, /verify..."
            className="h-8 rounded-md border border-hairline bg-surface-raised pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
      </div>

      {filtered.length === 0 ? (
        <p className="rounded-md border border-hairline bg-surface-sunken px-3 py-6 text-center text-xs text-muted-foreground">
          没有匹配的 Slash Command。
        </p>
      ) : (
        <ul className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {filtered.map((cmd) => (
            <li
              key={cmd.command}
              data-testid={`slash-cmd-${cmd.command.slice(1)}`}
              className="flex flex-col justify-between gap-2 rounded-md border border-hairline bg-surface-raised p-3"
            >
              <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-mono text-xs">
                    <span className="font-semibold text-brand">{cmd.command}</span>
                    <span className="text-muted-foreground">{cmd.args}</span>
                  </div>
                  <span className="rounded border border-hairline bg-control px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                    {cmd.capabilityScope}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">{cmd.summary}</p>
              </div>

              <div className="pt-1">
                <CopyableCodeChip value={cmd.example} label="示例" />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
