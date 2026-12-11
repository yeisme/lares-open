import {
  assertSafeOutboundUrl,
  pinnedOutboundRequest,
  type PinnedRequestInit,
  resolveSafeOutboundUrl,
} from '../channels/egress.js'
import {
  GitHubRepoMetaSchema,
  type ResearchSourceStatus,
} from '../../../packages/contracts/src/research-watch-venture.js'

export interface FetchOptions {
  fetchImpl?: PinnedRequestInit['testFetch']
  lookupFn?: PinnedRequestInit['lookupFn']
  allowPrivate?: boolean
  env?: Record<string, string | undefined>
  beforeSend?: () => void
  signal?: AbortSignal
}
const MAX_BYTES = 256 * 1024
const guidance = 'Use an authorized API, RSS feed, webhook or MCP connection for this source.'
const loginPath = /\/(?:login|sign[-_]?in)(?:\/|$)/i
const challenge =
  /cf-challenge|cf-chl-|captcha|verify (?:that )?you are human|turnstile|<input\b[^>]*type=["']?password\b/i

export class SourceError extends Error {
  constructor(readonly status: Exclude<ResearchSourceStatus, 'ok'>, readonly code: string) {
    super(code)
  }
}

async function boundedText(response: Response, signal: AbortSignal) {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const part = await reader.read()
      signal.throwIfAborted()
      if (part.done) break
      size += part.value.byteLength
      if (size > MAX_BYTES) {
        cancel()
        throw new SourceError('failed', 'response_too_large')
      }
      chunks.push(part.value)
    }
    return Buffer.concat(chunks).toString('utf8')
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

// A redirect gets a fresh DNS decision. Requests carrying credentials or a payload stay on the original origin.
export async function fetchSource(raw: string, opts: FetchOptions = {}, init: RequestInit = {}) {
  const timeout = AbortSignal.timeout(12_000)
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout
  const allowPrivate = !!opts.fetchImpl && opts.allowPrivate === true
  const policy = { allowPrivate, lookupFn: opts.lookupFn }
  let current = raw
  const request = async () => {
    for (let hop = 0; hop <= 5; hop++) {
      const resolved = await resolveSafeOutboundUrl(current, policy)
      signal.throwIfAborted()
      const response = await pinnedOutboundRequest(current, {
        ...init,
        resolved,
        signal,
        allowPrivate,
        redirect: 'manual',
        testFetch: opts.fetchImpl,
        beforeSend: opts.beforeSend,
        maxResponseBytes: MAX_BYTES,
      })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel()
        const location = response.headers.get('location')
        if (!location || hop === 5) throw new SourceError('failed', 'invalid_redirect')
        const next = new URL(location, current)
        if (
          (init.body ||
            [...new Headers(init.headers).keys()].some((h) =>
              !['accept', 'user-agent', 'if-none-match'].includes(h)
            )) &&
          next.origin !== resolved.url.origin
        ) throw new SourceError('failed', 'cross_origin_redirect')
        if (loginPath.test(next.pathname)) throw new SourceError('auth_or_challenge_required', 'login_required')
        current = next.href
        continue
      }
      const body = await boundedText(response, signal)
      const limited = response.status === 429 ||
        (response.status === 403 && resolved.url.hostname === 'api.github.com' &&
          (response.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(body)))
      if (limited) throw new SourceError('rate_limited', 'rate_limited')
      if (
        [401, 403].includes(response.status) || challenge.test(body) ||
        /(?:sign in|log in) to (?:continue|view|access)/i.test(body)
      ) {
        throw new SourceError('auth_or_challenge_required', 'authorization_required')
      }
      if (!response.ok && response.status !== 304) throw new SourceError('failed', 'http_' + response.status)
      return { body, headers: response.headers, status: response.status, url: current }
    }
    throw new SourceError('failed', 'invalid_redirect')
  }
  let abort: (() => void) | undefined
  try {
    return await Promise.race([
      request(),
      new Promise<never>((_, reject) => {
        abort = () => reject(new SourceError('failed', 'request_aborted'))
        signal.addEventListener('abort', abort, { once: true })
        if (signal.aborted) abort()
      }),
    ])
  } catch (err) {
    if (err instanceof SourceError) throw err
    const code = err instanceof Error ? err.message : ''
    if (['blocked_target', 'embedded_credentials', 'unsupported_protocol'].includes(code)) {
      throw new SourceError('blocked_ssrf', code)
    }
    throw new SourceError(
      'failed',
      ['dns_lookup_failed', 'provider_response_too_large'].includes(code) ? code : 'fetch_failed',
    )
  } finally {
    if (abort) signal.removeEventListener('abort', abort)
  }
}

export function plainText(html: string) {
  return html.replace(/<(script|style|nav|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<h([1-6])\b[^>]*>/gi, (_, n) => '\n' + '#'.repeat(Number(n)) + ' ')
    .replace(/<li\b[^>]*>/gi, '\n- ').replace(/<\/(?:p|div|li|h[1-6])>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '').replace(/&(amp|quot|apos|lt|gt|nbsp|#\d+|#x[\da-f]+);/gi, (_, entity: string) => {
      const names: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' }
      if (!entity.startsWith('#')) return names[entity.toLowerCase()] ?? ''
      const n = entity[1]?.toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1))
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
    }).replace(/[^\S\n]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

function failure(err: unknown) {
  const e = err instanceof SourceError ? err : new SourceError('failed', 'invalid_response')
  return {
    status: e.status,
    error_code: e.code,
    guidance: e.status === 'auth_or_challenge_required'
      ? guidance
      : e.status === 'rate_limited'
      ? 'Retry after the provider rate limit resets.'
      : undefined,
  }
}

export async function webFetchSafe(url: string, opts: FetchOptions = {}) {
  try {
    const { body } = await fetchSource(url, opts)
    const title = plainText(body.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '') || new URL(url).hostname
    return { status: 'ok' as const, title, markdown: plainText(body.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, '')) }
  } catch (err) {
    return failure(err)
  }
}

export function githubName(raw: string) {
  const url = assertSafeOutboundUrl(raw)
  const webMatch =
    url.origin === 'https://github.com'
      ? url.pathname.match(/^\/([a-z\d-]+)\/([\w.-]+)(?:\/releases(?:\/latest)?)?\/?$/i)
      : null
  const apiMatch =
    url.origin === 'https://api.github.com'
      ? url.pathname.match(/^\/repos\/([a-z\d-]+)\/([\w.-]+)(?:\/releases(?:\/latest)?)?\/?$/i)
      : null
  const match = webMatch ?? apiMatch
  if (!match || ['.', '..'].includes(match[2]!)) {
    throw new SourceError('failed', 'invalid_github_repo')
  }
  return match[1] + '/' + match[2]!.replace(/\.git$/, '')
}

export async function githubRepoInspect(url: string, opts: FetchOptions = {}) {
  try {
    const name = githubName(url)
    const token = (opts.env ?? process.env).GITHUB_TOKEN
    const headers = {
      accept: 'application/vnd.github+json',
      'user-agent': 'Lares',
      ...(token && { authorization: 'Bearer ' + token }),
    }
    const json = async (suffix: string, optional = false) => {
      try {
        return JSON.parse((await fetchSource('https://api.github.com/repos/' + name + suffix, opts, { headers })).body)
      } catch (err) {
        if (optional && err instanceof SourceError && err.code === 'http_404') return null
        throw err
      }
    }
    const repo = await json('')
    const readme = await json('/readme', true)
    const latest = await json('/releases/latest', true)
    const meta = GitHubRepoMetaSchema.parse({
      full_name: repo.full_name,
      description: repo.description,
      stars: repo.stargazers_count,
      forks: repo.forks_count,
      open_issues: repo.open_issues_count,
      language: repo.language,
      license: repo.license?.spdx_id,
      topics: repo.topics,
      pushed_at: repo.pushed_at,
      latest_release: latest &&
        { tag_name: latest.tag_name, published_at: latest.published_at ?? undefined, name: latest.name ?? undefined },
    })
    return {
      status: 'ok' as const,
      title: meta.full_name,
      github_meta: meta,
      readme: Buffer.from(readme?.content ?? '', 'base64').subarray(0, 8192).toString('utf8'),
    }
  } catch (err) {
    return failure(err)
  }
}

function element(xml: string, tag: string) {
  const value = xml.match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '\\s*>', 'i'))?.[1] ?? ''
  return plainText(value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'))
}
export function parseFeed(xml: string, base: string) {
  if (!/<(?:rss|feed|rdf:RDF)\b/i.test(xml)) throw new SourceError('failed', 'invalid_feed')
  return Array.from(xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)).slice(0, 25).map(([, , item = '']) => {
    const atomLinks = item.match(/<link\b[^>]+>/gi) ?? []
    const alt = atomLinks.find((tag) => !/\brel\s*=/i.test(tag) || /\brel=["']alternate["']/i.test(tag))
    const raw = element(item, 'link') || plainText(alt?.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1] ?? '')
    let link = ''
    try {
      if (raw) {
        const dest = new URL(raw, base)
        if (['http:', 'https:'].includes(dest.protocol)) link = dest.href
      }
    } catch {}
    return {
      title: element(item, 'title'),
      link,
      guid: element(item, 'guid') || element(item, 'id'),
      pubDate: element(item, 'pubDate') || element(item, 'published') || element(item, 'updated'),
      summary: (element(item, 'description') || element(item, 'summary') || element(item, 'content')).slice(0, 1500),
    }
  })
}

export async function rssFeedInspect(url: string, opts: FetchOptions = {}) {
  try {
    const source = await fetchSource(url, opts)
    return {
      status: 'ok' as const,
      title: element(source.body, 'title') || new URL(url).hostname,
      items: parseFeed(source.body, source.url),
    }
  } catch (err) {
    return failure(err)
  }
}

export async function webSearchOptional(query: string, opts: FetchOptions = {}) {
  const env = opts.env ?? process.env
  if (!query.trim()) return { status: 'failed', error_code: 'empty_query' }
  try {
    let url: URL, init: RequestInit = {}, provider: string
    if (env.TAVILY_API_KEY || env.FIRECRAWL_API_KEY) {
      const tavily = !!env.TAVILY_API_KEY
      provider = tavily ? 'tavily' : 'firecrawl'
      url = new URL(tavily ? 'https://api.tavily.com/search' : 'https://api.firecrawl.dev/v2/search')
      init = {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + (env.TAVILY_API_KEY || env.FIRECRAWL_API_KEY),
          'content-type': 'application/json',
        },
        body: JSON.stringify(tavily ? { query, max_results: 8 } : { query, limit: 8 }),
      }
    } else if (env.BRAVE_API_KEY || env.SEARXNG_URL) {
      provider = env.BRAVE_API_KEY ? 'brave' : 'searxng'
      url = env.BRAVE_API_KEY
        ? new URL('https://api.search.brave.com/res/v1/web/search')
        : new URL('search', env.SEARXNG_URL!.replace(/\/?$/, '/'))
      url.searchParams.set('q', query)
      if (env.BRAVE_API_KEY) init.headers = { 'X-Subscription-Token': env.BRAVE_API_KEY }
      else url.searchParams.set('format', 'json')
    } else {return {
        status: 'search_provider_unconfigured',
        guidance: 'Configure Tavily, Firecrawl, Brave Search or SearXNG.',
      }}
    const data = JSON.parse((await fetchSource(url.href, opts, init)).body)
    const rows = data.results ?? data.data?.web ?? data.web?.results ?? data.data
    if (!Array.isArray(rows)) throw new SourceError('failed', 'invalid_search_response')
    return {
      status: 'ok',
      provider,
      results: rows.filter((row) => typeof row?.url === 'string').slice(0, 8).map((row) => ({
        title: String(row.title ?? row.url),
        url: row.url as string,
        summary: String(row.description ?? row.content ?? '').slice(0, 1000),
      })),
    }
  } catch (err) {
    return failure(err)
  }
}
