import { createHash } from 'node:crypto'
import { canonicalJson } from '../../../packages/contracts/src/social-workos.js'
import {
  type VentureLaunchPreview,
  VentureLaunchPreviewRequestSchema,
  type VentureLaunchReceipt,
  VentureLaunchRequestSchema,
} from '../../../packages/contracts/src/research-watch-venture.js'
import type { ControlPlane } from '../core.js'
import { ControlPlaneApiError } from '../errors.js'
import { assertDecisionWrite } from '../decisions/mutation.js'
import { parsed } from '../research/batch-ingest.js'
import { getMatrix } from '../research/opportunity-matrix.js'
import { watchersFor } from '../watchers/service.js'

const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')
function blueprint(control: ControlPlane, owner: string, raw: unknown) {
  const input = parsed(VentureLaunchPreviewRequestSchema, raw)
  const candidate = getMatrix(control, owner, input.matrix_ref).candidates.find((c) =>
    c.candidate_id === input.candidate_id
  )
  if (!candidate) {
    throw new ControlPlaneApiError(404, 'candidate_not_found', 'Candidate not found in the selected matrix.')
  }
  const plan = candidate.execution_plan
  const milestones = plan.milestones.slice(0, 5)
  const team = input.create_team === false ? undefined : (plan.suggested_team_name ?? candidate.title + ' pilot team')
  const watch = input.create_watch !== false && plan.suggested_watch
    ? {
      ...plan.suggested_watch,
      on_change: {
        ...plan.suggested_watch.on_change,
        notify_channels: input.notify_channels ?? plan.suggested_watch.on_change.notify_channels,
      },
    }
    : undefined
  const preview: VentureLaunchPreview = {
    schema: 'lares.venture_launch_preview.v1',
    matrix_ref: input.matrix_ref,
    candidate_id: input.candidate_id,
    candidate_title: candidate.title,
    approval_digest: digest([owner, input.matrix_ref, input.candidate_id, plan, team ?? null, watch ?? null]),
    goal_title: plan.goal_title,
    goal_criteria: plan.goal_criteria,
    task_titles: milestones.map((m) => m.title),
    bot_name: plan.suggested_bot_name,
    team_name: team,
    watch_preview: watch &&
      { display_name: watch.display_name, kind: watch.kind, url: watch.url, interval_minutes: watch.interval_minutes },
    summary: 'Create a goal, ' + milestones.length + ' linked tasks and a pilot bot for ' + candidate.title + '.',
  }
  return { preview, plan, milestones, watch, sourceUrls: candidate.source_urls }
}
export function previewVenture(control: ControlPlane, owner: string, raw: unknown) {
  return blueprint(control, owner, raw).preview
}

export async function launchVenture(
  control: ControlPlane,
  owner: string,
  raw: unknown,
  key?: string,
): Promise<VentureLaunchReceipt> {
  const receipt = commitVenture(control, owner, raw, key)
  const store = control.store
  if ('flushPersistence' in store && typeof store.flushPersistence === 'function') await store.flushPersistence()
  return receipt
}

function commitVenture(control: ControlPlane, owner: string, raw: unknown, key?: string): VentureLaunchReceipt {
  assertDecisionWrite(control, owner)
  const input = parsed(VentureLaunchRequestSchema, raw)
  if (!input.confirmed) {
    throw new ControlPlaneApiError(403, 'confirmation_required', 'Confirm the venture preview before launching.')
  }
  if (!key?.trim()) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Provide an Idempotency-Key.')
  const store = control.store, scope = JSON.stringify(['venture.launch', owner, key]), fingerprint = digest(input)
  const prior = store.mutationIdempotency.get(scope)
  if (prior) {
    if (prior.digest !== fingerprint) {
      throw new ControlPlaneApiError(409, 'idempotency_conflict', 'This key belongs to another launch.')
    }
    return structuredClone(prior.result as VentureLaunchReceipt)
  }
  const { preview, plan, milestones, watch, sourceUrls } = blueprint(control, owner, input)
  if (input.approval_digest && preview.approval_digest !== input.approval_digest) {
    throw new ControlPlaneApiError(409, 'stale_preview', 'Review the latest blueprint.')
  }
  const ref = 'venture_' + crypto.randomUUID()
  // All resource constructors below are synchronous and insert new rows. Defer subscribers and snapshot persistence
  // until the receipt and the complete graph exist, restoring inserted rows and event cursors on rejection.
  const tables = [
    store.goals,
    store.bots,
    store.agentTeams,
    store.todos,
    store.artifacts,
    store.watchRules,
    store.ventures,
    store.mutationIdempotency,
  ]
  const originalKeys = tables.map((t) => new Set(t.keys()))
  const subscribers = store.subscribers,
    onMutation = store.onMutation,
    cursor = store.events.length,
    ownerSeq = store.ownerEventSeq.get(owner)
  store.subscribers = new Set()
  store.onMutation = () => {}
  let receipt: VentureLaunchReceipt
  try {
    const goal = control.createGoal(owner, { title: preview.goal_title, success_criteria: preview.goal_criteria })
    const bot = control.createBot(owner, {
      display_name: preview.bot_name,
      job: 'research',
      role_summary: plan.suggested_bot_role,
    }, ref).bot
    const team = preview.team_name
      ? control.createTeam(owner, {
        display_name: preview.team_name,
        purpose: preview.goal_criteria,
        goal_ref: goal.ref,
        lead_bot_ref: bot.bot_ref,
      })
      : undefined
    const todoRefs: string[] = []
    for (const milestone of milestones) {
      const todo = control.todos.create(owner, {
        title: milestone.title,
        body: milestone.description,
        goal_ref: goal.ref,
        assignee: { kind: 'bot', ref: bot.bot_ref },
        blocked_by: todoRefs.slice(-1),
        acceptance_criteria: milestone.acceptance_criteria,
      }, ref + '-' + todoRefs.length).todo
      if (todo.blocked_by.length) todo.status = 'blocked'
      todoRefs.push(todo.todo_ref)
    }
    const rule = watch
      ? watchersFor(control).create(owner, {
        ...watch,
        on_change: { ...watch.on_change, wake_bot_ref: watch.on_change.wake_bot_ref ?? bot.bot_ref },
      })
      : undefined
    const markdown = [
      '# ' + preview.goal_title,
      plan.goal_criteria,
      '## Source',
      ...sourceUrls,
      '## Execution plan',
      ...milestones.map((m, i) =>
        (i + 1) + '. ' + m.title + '\n   ' + m.description + '\n   Acceptance: ' + m.acceptance_criteria
      ),
    ].join('\n\n')
    const artifact = control.artifacts.createArtifact(owner, {
      title: preview.goal_title,
      kind: 'markdown',
      sensitivity: 'private',
      mime: 'text/markdown',
      goal_ref: goal.ref,
      bot_ref: bot.bot_ref,
      team_ref: team?.team_ref,
      content: { text: markdown },
    })
    receipt = {
      schema: 'lares.venture_launch_receipt.v1',
      venture_ref: ref,
      owner_ref: owner,
      matrix_ref: input.matrix_ref,
      candidate_id: input.candidate_id,
      candidate_title: preview.candidate_title,
      idempotency_key: key,
      goal_ref: goal.ref,
      todo_refs: todoRefs,
      bot_ref: bot.bot_ref,
      team_ref: team?.team_ref,
      watch_refs: rule ? [rule.watch_ref] : [],
      routine_refs: [],
      artifact_ref: artifact.artifact_ref,
      launched_at: new Date().toISOString(),
    }
    store.ventures.set(ref, receipt)
    store.mutationIdempotency.set(scope, { digest: fingerprint, result: receipt })
  } catch (err) {
    tables.forEach((t, i) => {
      for (const k of t.keys()) if (!originalKeys[i]!.has(k)) t.delete(k)
    })
    store.events.length = cursor
    if (ownerSeq === undefined) store.ownerEventSeq.delete(owner)
    else store.ownerEventSeq.set(owner, ownerSeq)
    throw err
  } finally {
    store.subscribers = subscribers
    store.onMutation = onMutation
  }
  store.onMutation()
  for (const event of store.events.slice(cursor)) {
    for (const notify of subscribers) {
      try {
        notify(event)
      } catch {}
    }
  }
  return structuredClone(receipt)
}
