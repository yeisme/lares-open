import { createHmac } from 'node:crypto'
import type { ControlPlane } from '../core.js'
import { ControlPlaneApiError } from '../errors.js'
import {
  type WatchCheckReceipt,
  type WatchRule,
  WatchRuleCreateInputSchema,
} from '../../../packages/contracts/src/research-watch-venture.js'
import { assertDecisionWrite } from '../decisions/mutation.js'
import { resolveGoogleDecisionConfig } from '../decisions/client.js'
import { assertSafeOutboundUrl } from '../channels/egress.js'
import { type FetchOptions, fetchSource, githubName, SourceError } from '../research/fetcher.js'
import { parsed } from '../research/batch-ingest.js'
import { evaluateWatch } from './evaluator.js'

interface CheckOptions extends FetchOptions {
  modelFetch?: typeof fetch
  now?: number
}
const services = new WeakMap<ControlPlane, WatcherService>()
export function watchersFor(control: ControlPlane) {
  let service = services.get(control)
  if (!service) {
    service = new WatcherService(control)
    services.set(control, service)
  }
  return service
}
class WatcherService {
  private checking = new Set<string>()
  constructor(private control: ControlPlane) {}
  private get store() {
    return this.control.store
  }
  list(owner: string) {
    return [...this.store.watchRules.values()].filter((r) => r.owner_ref === owner)
  }
  get(owner: string, ref: string) {
    const rule = this.store.watchRules.get(ref)
    if (!rule || rule.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'watch_not_found', 'Watch rule not found.')
    }
    return rule
  }
  receipts(owner: string, ref: string) {
    this.get(owner, ref)
    return [...this.store.watchReceipts.values()].filter((r) => r.watch_ref === ref).reverse()
  }
  private validate(owner: string, raw: unknown, opts: FetchOptions) {
    assertDecisionWrite(this.control, owner)
    const v = parsed(WatchRuleCreateInputSchema, raw)
    try {
      const policy = { allowPrivate: !!opts.fetchImpl && opts.allowPrivate === true }
      assertSafeOutboundUrl(v.url, policy)
      if (v.kind === 'github_release') githubName(v.url)
      if (v.on_change.outbound_webhook_url) assertSafeOutboundUrl(v.on_change.outbound_webhook_url, policy)
    } catch {
      throw new ControlPlaneApiError(
        400,
        'invalid_watch_target',
        'Provide a public HTTP or HTTPS target for the selected watch kind.',
      )
    }
    const op = v.condition.operator
    if (
      v.kind === 'json_threshold' &&
      (v.condition.json_path?.split('.').some((k) => ['constructor', '__proto__', 'prototype'].includes(k)) ||
        (['lt', 'lte', 'gt', 'gte'].includes(op) && typeof v.condition.threshold !== 'number') ||
        (op === 'eq' && v.condition.threshold === undefined) ||
        (op === 'contains' && !(v.condition.keyword ?? v.condition.threshold)))
    ) {
      throw new ControlPlaneApiError(400, 'invalid_condition', 'Supply a safe JSON path and a compatible threshold.')
    }
    if (
      v.on_change.wake_bot_ref && this.store.bots.get(v.on_change.wake_bot_ref)?.owner_ref !== owner ||
      v.on_change.wake_team_ref && this.store.agentTeams.get(v.on_change.wake_team_ref)?.owner_ref !== owner
    ) {
      throw new ControlPlaneApiError(404, 'wake_target_not_found', 'Wake target not found.')
    }
    return {
      ...v,
      on_change: { ...v.on_change, semantic_min_prob: v.on_change.semantic_min_prob ?? 0.75 },
      tags: v.tags ?? [],
      cooldown_minutes: v.cooldown_minutes ?? 30,
      max_checks_per_hour: v.max_checks_per_hour ?? 6,
    }
  }
  create(owner: string, raw: unknown, opts: FetchOptions = {}) {
    const v = this.validate(owner, raw, opts)
    const now = new Date().toISOString()
    const rule: WatchRule = {
      ...v,
      schema: 'lares.watch_rule.v1',
      watch_ref: 'watch_' + crypto.randomUUID(),
      owner_ref: owner,
      state: 'active',
      zero_llm_unchanged_count: 0,
      trigger_count: 0,
      next_check_at: now,
      revision: 1,
      created_at: now,
      updated_at: now,
    }
    this.store.watchRules.set(rule.watch_ref, rule)
    this.store.onMutation()
    return rule
  }
  update(owner: string, ref: string, patch: unknown, opts: FetchOptions = {}) {
    assertDecisionWrite(this.control, owner)
    const rule = this.get(owner, ref)
    if (
      !patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length ||
      Object.keys(patch).some((k) => !Object.hasOwn(WatchRuleCreateInputSchema.shape, k))
    ) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Supply one or more editable watch fields.')
    }
    const next = this.validate(owner, { ...rule, ...patch }, opts)
    if (
      rule.url !== next.url || rule.kind !== next.kind ||
      JSON.stringify(rule.condition) !== JSON.stringify(next.condition)
    ) {
      rule.last_hash = null
      rule.last_etag = null
      rule.last_value = null
      rule.last_triggered_at = null
    }
    Object.assign(rule, next)
    rule.revision++
    rule.updated_at = new Date().toISOString()
    rule.next_check_at = rule.state === 'active' ? rule.updated_at : null
    this.store.onMutation()
    return rule
  }
  toggle(owner: string, ref: string, state?: unknown) {
    assertDecisionWrite(this.control, owner)
    const rule = this.get(owner, ref)
    if (state !== undefined && state !== 'active' && state !== 'paused') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Use active or paused.')
    }
    if (state === rule.state) return rule
    rule.state = state ?? (rule.state === 'active' ? 'paused' : 'active')
    rule.updated_at = new Date().toISOString()
    rule.next_check_at = rule.state === 'active' ? rule.updated_at : null
    rule.revision++
    this.store.onMutation()
    return rule
  }
  remove(owner: string, ref: string) {
    assertDecisionWrite(this.control, owner)
    for (const receipt of this.receipts(owner, ref)) this.store.watchReceipts.delete(receipt.check_ref)
    this.store.watchRules.delete(ref)
    this.store.onMutation()
    return { watch_ref: ref, deleted: true }
  }
  async checkNow(owner: string, ref: string, opts: CheckOptions = {}) {
    assertDecisionWrite(this.control, owner)
    const rule = this.get(owner, ref), now = opts.now ?? Date.now()
    if (rule.state !== 'active' || this.checking.has(ref)) {
      throw new ControlPlaneApiError(409, 'watch_unavailable', 'Watch is paused or already checking.')
    }
    const recent = this.receipts(owner, ref).filter((r) => Date.parse(r.checked_at) > now - 3600000)
    if (recent.length >= rule.max_checks_per_hour) {
      rule.next_check_at = new Date(Math.min(...recent.map((r) => Date.parse(r.checked_at))) + 3600000).toISOString()
      this.store.onMutation()
      throw new ControlPlaneApiError(429, 'watch_rate_limited', 'Hourly watch check limit reached.')
    }
    const revision = rule.revision, at = new Date(now).toISOString()
    const guard = () => {
      assertDecisionWrite(this.control, owner)
      if (this.store.watchRules.get(ref) !== rule || rule.revision !== revision) {
        throw new ControlPlaneApiError(409, 'watch_changed', 'Rule changed during the check.')
      }
    }
    const receipt: WatchCheckReceipt = {
      schema: 'lares.watch_check_receipt.v1',
      check_ref: 'check_' + crypto.randomUUID(),
      watch_ref: ref,
      status: 'unknown',
      llm_tokens_used: 0,
      checked_at: at,
      actions_dispatched: [],
    }
    this.checking.add(ref)
    try {
      const release = rule.kind === 'github_release'
      const url = release ? 'https://api.github.com/repos/' + githubName(rule.url) + '/releases/latest' : rule.url
      const token = release && (opts.env ?? process.env).GITHUB_TOKEN
      const headers: Record<string, string> = {
        'user-agent': 'Lares',
        ...(token && { authorization: 'Bearer ' + token }),
      }
      if (rule.last_etag) headers['if-none-match'] = rule.last_etag
      const source = await fetchSource(url, { ...opts, beforeSend: guard }, { headers })
      guard()
      const etag = source.headers.get('etag') ?? (source.status === 304 ? rule.last_etag : null) ?? null
      const observation = evaluateWatch(rule, source.body, etag, source.status)
      Object.assign(receipt, {
        observed_hash: observation.observed_hash,
        observed_value: observation.observed_value,
        diff_summary: observation.diff_summary,
      })
      if (!observation.changed) {
        receipt.status = 'unchanged'
        rule.zero_llm_unchanged_count++
      } else if (rule.last_triggered_at && now - Date.parse(rule.last_triggered_at) < rule.cooldown_minutes * 60000) {
        receipt.status = 'changed_cooldown'
      } else {
        const action = rule.on_change
        if (action.semantic_filter_prompt) {
          const cfg = resolveGoogleDecisionConfig(owner, { env: opts.env })
          if (cfg.ready) {
            const { runDecisionPasses } = await import('../decisions/routes.js')
            const [pass] = await runDecisionPasses(
              this.control,
              owner,
              cfg,
              {},
              [{ relevant: { type: 'noul', instructions: action.semantic_filter_prompt } }],
              async () => ({
                input: JSON.stringify({
                  change: observation.diff_summary,
                  previous: rule.last_value,
                  current: observation.observed_value,
                }),
              }),
              { fetchImpl: opts.modelFetch, signal: opts.signal },
            )
            guard()
            const answer = pass?.results.relevant
            if (answer?.type !== 'noul') throw new Error('semantic_result_missing')
            receipt.semantic_prob = answer.noul
            receipt.llm_tokens_used = pass!.usage.prompt_token_count
          }
        }
        if (receipt.semantic_prob !== undefined && receipt.semantic_prob < (action.semantic_min_prob ?? 0.75)) {
          receipt.status = 'changed_filtered_out'
        } else {
          guard()
          // Commit the observation and an unknown receipt before any external effect. Restart never repeats it blindly.
          rule.last_hash = observation.observed_hash
          rule.last_value = observation.observed_value
          rule.last_triggered_at = at
          rule.last_receipt = receipt
          this.store.watchReceipts.set(receipt.check_ref, receipt)
          this.store.onMutation()
          const store = this.store
          if ('flushPersistence' in store && typeof store.flushPersistence === 'function') {
            await store.flushPersistence()
          }
          guard()
          await this.dispatch(rule, receipt, { ...opts, beforeSend: guard }, guard)
          receipt.status = 'changed_triggered'
          rule.trigger_count++
        }
      }
      rule.last_hash = observation.observed_hash
      rule.last_value = observation.observed_value
      rule.last_etag = etag
    } catch (err) {
      if (err instanceof ControlPlaneApiError && [423, 409].includes(err.status)) throw err
      receipt.status =
        err instanceof SourceError && (err.status === 'blocked_ssrf' || err.status === 'auth_or_challenge_required')
          ? err.status
          : this.store.watchReceipts.has(receipt.check_ref) ||
              (err instanceof ControlPlaneApiError && err.status === 504)
          ? 'unknown'
          : 'failed'
      receipt.error_code = err instanceof SourceError || err instanceof ControlPlaneApiError
        ? err.code
        : 'watch_check_failed'
      if (receipt.status === 'auth_or_challenge_required') {
        receipt.diff_summary = 'Use an authorized API, RSS feed, webhook or MCP connection.'
      }
      if (receipt.status === 'unknown') rule.state = 'paused'
    } finally {
      this.checking.delete(ref)
    }
    guard()
    rule.last_checked_at = at
    rule.last_receipt = receipt
    rule.next_check_at = rule.state === 'paused' ? null : new Date(now + rule.interval_minutes * 60000).toISOString()
    rule.updated_at = at
    rule.revision++
    this.store.watchReceipts.set(receipt.check_ref, receipt)
    this.store.onMutation()
    return receipt
  }
  private async dispatch(rule: WatchRule, receipt: WatchCheckReceipt, opts: FetchOptions, guard: () => void) {
    const owner = rule.owner_ref, ref = receipt.check_ref, action = rule.on_change
    const message = rule.display_name + ': ' + receipt.diff_summary
    this.store.emit('watch.changed', rule.watch_ref, { owner_ref: owner }, { check_ref: ref, kind: rule.kind })
    receipt.actions_dispatched.push('event:watch.changed')
    if (!this.store.killSwitches.notification) {
      this.store.notifications.set(ref, {
        notification_id: ref,
        owner_ref: owner,
        category: 'run_result',
        severity: 'info',
        sensitivity: 'private',
        title: rule.display_name,
        full_summary: message,
        redacted_preview: 'A watched source changed.',
        allowed_actions: [],
        revision: 1,
        updated_at: receipt.checked_at,
      })
      receipt.actions_dispatched.push('in_app')
      const { channelsFor } = await import('../channels/service.js')
      for (const channel of new Set(action.notify_channels)) {
        guard()
        const delivery = await channelsFor(this.control).deliverWatchChange(owner, channel, ref)
        if (delivery?.status === 'sent') receipt.actions_dispatched.push(channel)
        if (delivery?.status === 'unknown') throw new Error('channel_delivery_unknown')
      }
    }
    guard()
    if (action.wake_bot_ref && !this.store.killSwitches.wake) {
      this.control.sendBotMessage(owner, action.wake_bot_ref, { body: message }, ref)
      receipt.actions_dispatched.push('bot:' + action.wake_bot_ref)
    }
    if (action.wake_team_ref && !this.store.killSwitches.wake) {
      this.control.sendTeamMessage(owner, action.wake_team_ref, { body: message }, ref)
      receipt.actions_dispatched.push('team:' + action.wake_team_ref)
    }
    if (action.outbound_webhook_url && !this.store.killSwitches.notification) {
      const secret = (opts.env ?? process.env).LARES_WATCH_WEBHOOK_SECRET
      if (!secret) throw new SourceError('failed', 'webhook_signing_secret_unconfigured')
      const body = JSON.stringify({
        event: 'watch.changed',
        check_ref: ref,
        watch_ref: rule.watch_ref,
        checked_at: receipt.checked_at,
        diff_summary: receipt.diff_summary,
      })
      const signature = createHmac('sha256', secret).update(body).digest('hex')
      await fetchSource(action.outbound_webhook_url, opts, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-Lares-Signature': 'sha256=' + signature },
        body,
      })
      receipt.actions_dispatched.push('webhook')
    }
  }
  async tickDue(owner: string, now = Date.now(), opts: CheckOptions = {}) {
    if (this.store.deviceLocked.get(owner) || this.store.killSwitches.writer) return
    const due = this.list(owner).filter((r) =>
      r.state === 'active' && r.next_check_at && Date.parse(r.next_check_at) <= now
    )
      .sort((a, b) => a.next_check_at!.localeCompare(b.next_check_at!)).slice(0, 8)
    for (let i = 0; i < due.length; i += 4) {
      await Promise.allSettled(due.slice(i, i + 4).map((r) => this.checkNow(owner, r.watch_ref, { ...opts, now })))
    }
  }
}
