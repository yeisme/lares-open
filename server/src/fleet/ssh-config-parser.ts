/**
 * Safe `~/.ssh/config` parser for the Mira Remote Devices picker.
 *
 * Only connection metadata is extracted (alias, HostName, User, Port, IdentityFile
 * path label, ProxyJump). Key material, certificate contents, environment values and
 * arbitrary `Match`/`Include` directives are never read or returned. Identities are
 * reduced to their basename so an absolute home path never leaves the host.
 *
 * Supports the OpenSSH directive grammar loosely: `Key Value`, `Key=Value`, case-insensitive
 * keys, `#` comments, quoted values, `Host`/`Match` blocks (Match blocks are skipped
 * because their criteria cannot be evaluated safely here), and `Include` is ignored.
 */

export type SshHostEntry = {
  host: string
  host_name?: string
  user?: string
  port?: number
  /** Basename only (e.g. `id_ed25519`); never the absolute path. */
  identity_file?: string
  proxy_jump?: string
  is_wildcard: boolean
  is_match_block: false
}

export type SshConfigParseResult = {
  hosts: SshHostEntry[]
  /** Number of directives that were recognised but intentionally not surfaced (Include, Match, SetEnv, ...). */
  skipped_directives: number
  truncated: boolean
}

const MAX_CONFIG_BYTES = 256 * 1024
const MAX_HOSTS = 500

const READ_DIRECTIVES = new Set(['host', 'hostname', 'user', 'port', 'identityfile', 'proxyjump'])

/** Split a line into tokens honouring double quotes; `#` starts a comment only at token start. */
export function tokenize(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quoted) {
      if (c === '"') quoted = false
      else cur += c
      continue
    }
    if (c === '"') { quoted = true; continue }
    if (c === '#' && cur === '') break
    if (c === ' ' || c === '\t') {
      if (cur) { out.push(cur); cur = '' }
      continue
    }
    cur += c
  }
  if (cur) out.push(cur)
  return out
}

/** `Key=Value` and `Key Value` are both legal; returns [key, rest]. */
export function splitDirective(tokens: string[]): { key: string; value: string } {
  if (tokens.length === 0) return { key: '', value: '' }
  const first = tokens[0]
  const eq = first.indexOf('=')
  if (eq > 0) {
    const key = first.slice(0, eq)
    const rest = [first.slice(eq + 1), ...tokens.slice(1)].filter(Boolean)
    return { key, value: rest.join(' ') }
  }
  return { key: first, value: tokens.slice(1).join(' ') }
}

const basename = (p: string) => {
  const clean = p.replace(/[\\/]+/g, '/').replace(/\/+$/, '')
  const i = clean.lastIndexOf('/')
  return i >= 0 ? clean.slice(i + 1) : clean
}

export function parseSshConfig(text: string): SshConfigParseResult {
  const hosts: SshHostEntry[] = []
  let skipped = 0
  let truncated = false
  if (Buffer.byteLength(text, 'utf8') > MAX_CONFIG_BYTES) {
    text = Buffer.from(text, 'utf8').subarray(0, MAX_CONFIG_BYTES).toString('utf8')
    truncated = true
  }
  let current: SshHostEntry | undefined
  let inMatch = false
  const flush = () => {
    if (current && !inMatch) {
      if (hosts.length >= MAX_HOSTS) truncated = true
      else hosts.push(current)
    }
    current = undefined
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const { key, value } = splitDirective(tokenize(line))
    const k = key.toLowerCase()
    if (!k) continue
    if (k === 'match') {
      // Match criteria depend on runtime facts (user, exec, originalhost); skip the block.
      flush()
      inMatch = true
      skipped++
      continue
    }
    if (k === 'host') {
      flush()
      inMatch = false
      const patterns = value.split(/\s+/).filter(Boolean)
      // Only concrete single hosts are offered as devices; negations and multi-pattern
      // Host lines are skipped rather than guessed.
      if (patterns.length !== 1 || patterns[0].startsWith('!')) {
        skipped++
        inMatch = true // swallow the block so its directives don't attach to the wrong host
        continue
      }
      const name = patterns[0]
      current = { host: name, is_wildcard: /[*?]/.test(name), is_match_block: false }
      if (current.is_wildcard) skipped++ // still listed (useful as a label) but not a connectable device
      continue
    }
    if (!current || inMatch) {
      // Directive outside any Host block (global) or inside a skipped block.
      if (READ_DIRECTIVES.has(k)) skipped++
      continue
    }
    if (!READ_DIRECTIVES.has(k)) {
      if (k === 'include' || k === 'setenv' || k === 'certificatefile' || k === 'localcommand' || k === 'remotecommand' || k === 'proxycommand') skipped++
      continue
    }
    switch (k) {
      case 'hostname':
        current.host_name = value
        break
      case 'user':
        current.user = value
        break
      case 'port': {
        const n = Number(value)
        if (Number.isInteger(n) && n > 0 && n <= 65535) current.port = n
        break
      }
      case 'identityfile':
        // Keep only the first identity's basename; never the path.
        if (!current.identity_file) current.identity_file = basename(value)
        break
      case 'proxyjump':
        current.proxy_jump = value.replace(/^none$/i, '')
        break
    }
  }
  flush()
  return { hosts, skipped_directives: skipped, truncated }
}

/** Convenience: list hosts that are actually connectable (concrete alias, has a HostName or is itself a name). */
export function connectableHosts(result: SshConfigParseResult): SshHostEntry[] {
  return result.hosts.filter((h) => !h.is_wildcard)
}
