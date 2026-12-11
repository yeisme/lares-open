import { createHash } from 'node:crypto'
import type { WatchRule } from '../../../packages/contracts/src/research-watch-venture.js'
import { parseFeed, plainText } from '../research/fetcher.js'

const hash = (s: string) => createHash('sha256').update(s).digest('hex')

export function readWatchPath(value: unknown, path: string) {
  for (const key of path.replace(/^\$\.?/, '').split('.').filter(Boolean)) {
    if (
      ['__proto__', 'constructor', 'prototype'].includes(key) || !value || typeof value !== 'object' ||
      !Object.hasOwn(value, key)
    ) {
      throw new Error('invalid_json_path')
    }
    value = (value as Record<string, unknown>)[key]
  }
  if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isFinite(value))) {
    throw new Error('invalid_observed_value')
  }
  return value as string | number
}

export function evaluateWatch(rule: WatchRule, body: string, etag: string | null = null, status = 200) {
  let value: string | number = '', digest: string, changed: boolean, summary: string
  const baseline = rule.last_hash != null
  if (status === 304) {
    if (!baseline) throw new Error('missing_baseline')
    return {
      changed: false,
      observed_hash: rule.last_hash!,
      observed_value: rule.last_value ?? null,
      diff_summary: 'ETag unchanged.',
      llm_tokens_used: 0 as const,
    }
  }
  if (rule.kind === 'rss_feed') {
    const ids = [...new Set(parseFeed(body, rule.url).map((e) => e.guid || e.link).filter(Boolean).map(hash))].sort()
    const previous = new Set(String(rule.last_value ?? '').split('\n'))
    const added = ids.filter((id) => !previous.has(id)).length
    value = ids.join('\n')
    digest = hash(value)
    changed = baseline && added > 0
    summary = changed ? added + ' new feed entries.' : 'No new feed entries.'
  } else if (rule.kind === 'json_threshold') {
    value = readWatchPath(JSON.parse(body), rule.condition.json_path ?? '')
    digest = hash(JSON.stringify(value))
    const { operator, threshold, keyword } = rule.condition
    let match = true
    if (operator === 'eq') match = value === threshold
    if (operator === 'contains') match = typeof value === 'string' && value.includes(String(keyword ?? threshold))
    if (['lt', 'lte', 'gt', 'gte'].includes(operator)) {
      if (typeof value !== 'number' || typeof threshold !== 'number') throw new Error('invalid_numeric_threshold')
      match = operator === 'lt'
        ? value < threshold
        : operator === 'lte'
        ? value <= threshold
        : operator === 'gt'
        ? value > threshold
        : value >= threshold
    }
    changed = baseline && digest !== rule.last_hash && match
    summary = changed
      ? 'Observed ' + String(value).slice(0, 180) + ' (' + operator + ').'
      : 'Threshold did not change or was not met.'
  } else {
    if (rule.kind === 'github_release') {
      const tag: unknown = JSON.parse(body).tag_name
      if (typeof tag !== 'string' || !tag) throw new Error('invalid_release')
      value = tag
      digest = hash(tag)
    } else {
      const normalized = plainText(body).replace(/\s+/g, ' ').trim()
      value = normalized.slice(0, 500)
      digest = hash(normalized)
    }
    changed = baseline && digest !== rule.last_hash
    summary = changed
      ? (rule.kind === 'github_release' ? 'New release ' + value : 'Page content changed: ' + value.slice(0, 180))
      : etag && etag === rule.last_etag
      ? 'ETag unchanged.'
      : 'Content unchanged.'
  }
  return {
    changed,
    observed_hash: digest,
    observed_value: value,
    diff_summary: baseline ? summary : 'Initial baseline recorded.',
    llm_tokens_used: 0 as const,
  }
}
