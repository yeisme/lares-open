import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { ControlPlane } from '../core.js'
import { createHttpHandler } from '../http/server.js'
import { executeCliArgs } from '../cli.js'
import { PersonalAssistantMcpServer } from '../mcp.js'
import { executeNativeTool, getNativeToolSpec } from '../runtime/native-tools.js'
import { runOpportunityMatrix } from '../research/opportunity-matrix.js'
import { createPgliteAssistantDb } from '../db/client.js'
import { PostgresStore, restoreStore, serializeStore } from '../persistence.js'
import { OFFICIAL_LARES_PACKS } from '../packs/service.js'
import { LaresPackSchema } from '../../../packages/contracts/src/packs.js'
import { VentureLaunchReceiptSchema } from '../../../packages/contracts/src/research-watch-venture.js'
import { launchVenture, previewVenture } from './launcher.js'

let control: ControlPlane
const owner = 'pilot-owner'
beforeEach(() => {
  control = new ControlPlane()
})
afterEach(() => control.dispose())
async function input() {
  const m = await runOpportunityMatrix(control, owner, { urls: ['https://example.org/pilot'], incognito: true }, {
    env: {},
    lookupFn: async () => [{ address: '8.8.8.8', family: 4 }],
    fetchImpl: async () => new Response('<title>Field notes</title>Source evidence'),
  })
  return { matrix_ref: m.matrix_ref, candidate_id: m.candidates[0]!.candidate_id }
}

test('preview binds resource choices and launch commits the whole graph, replayable after restore', async () => {
  const v = await input()
  const preview = previewVenture(control, owner, v)
  expect(previewVenture(control, owner, v)).toEqual(preview)
  expect(previewVenture(control, owner, { ...v, create_team: false }).approval_digest).not.toBe(preview.approval_digest)
  expect(control.store.goals.size).toBe(0)
  const request = { ...v, confirmed: true, approval_digest: preview.approval_digest }
  const r = VentureLaunchReceiptSchema.parse(await launchVenture(control, owner, request, 'once'))
  expect(await launchVenture(control, owner, request, 'once')).toEqual(r)
  expect(control.store.goals.size).toBe(1)
  expect(control.store.bots.size).toBe(1)
  expect(control.store.todos.size).toBe(3)
  expect(control.getGoal(owner, r.goal_ref)?.title).toBe(preview.goal_title)
  expect(control.store.agentTeams.get(r.team_ref!)?.lead_bot_ref).toBe(r.bot_ref)
  expect(control.store.watchRules.get(r.watch_refs[0]!)?.owner_ref).toBe(owner)
  expect(control.store.todos.get(r.todo_refs[1]!)?.blocked_by).toEqual([r.todo_refs[0]!])
  expect(control.artifacts.require(owner, r.artifact_ref)).toMatchObject({ goal_ref: r.goal_ref, kind: 'markdown' })
  const restored = new ControlPlane()
  try {
    restoreStore(restored.store, serializeStore(control.store))
    expect(await launchVenture(restored, owner, request, 'once')).toEqual(r)
    await expect(launchVenture(restored, owner, { ...request, create_watch: false }, 'once')).rejects.toMatchObject({
      status: 409,
    })
  } finally {
    restored.dispose()
  }
})

test('a failed milestone leaves no partial venture, idempotency rows or published events', async () => {
  const v = await input(), before = serializeStore(control.store)
  const seen: string[] = []
  control.store.subscribers.add((e) => seen.push(e.event_type))
  const op = spyOn(control.todos, 'create').mockImplementationOnce(() => {
    throw new Error('injected todo failure')
  })
  try {
    await expect(launchVenture(control, owner, { ...v, confirmed: true }, 'once')).rejects.toThrow(
      'injected todo failure',
    )
  } finally {
    op.mockRestore()
  }
  expect(serializeStore(control.store)).toEqual(before)
  expect(seen).toEqual([])
  expect((await launchVenture(control, owner, { ...v, confirmed: true }, 'once')).goal_ref).toBeTruthy()
})

test('HTTP requires confirmation, idempotency and unlock, checks preview digest and owner isolation', async () => {
  const v = await input(), handle = createHttpHandler(control)
  const req = async (path: string, body?: unknown, key?: string, user = owner) =>
    (await handle(
      new Request('http://localhost/v1/ventures' + path, {
        method: body ? 'POST' : 'GET',
        headers: { 'x-user-ref': user, ...(key && { 'idempotency-key': key }) },
        body: body ? JSON.stringify(body) : undefined,
      }),
    ))!
  const preview = await (await req('/preview', v)).json()
  expect(preview.approval_digest).toBeTruthy()
  expect((await req('/preview', v, undefined, 'other')).status).toBe(404)
  expect((await req('/launch', { ...v, confirmed: false }, 'launch')).status).toBe(403)
  const launch = { ...v, confirmed: true, create_team: false, create_watch: false }
  expect((await req('/launch', launch)).status).toBe(400)
  expect((await req('/launch', { ...launch, approval_digest: preview.approval_digest }, 'stale')).status).toBe(409)
  const [one, two] = await Promise.all([req('/launch', launch, 'launch'), req('/launch', launch, 'launch')])
  const receipt = await one.json()
  expect(await two.json()).toEqual(receipt)
  expect(receipt).toMatchObject({ watch_refs: [], goal_ref: expect.any(String) })
  expect(receipt.team_ref).toBeUndefined()
  expect(await (await req('')).json()).toMatchObject({ total: 1 })
  expect(await (await req('', undefined, undefined, 'other')).json()).toMatchObject({ total: 0 })
  control.store.deviceLocked.set(owner, true)
  expect((await req('/launch', launch, 'launch')).status).toBe(423)
})

test('catalog, CLI and native tools expose action types and keep Tier 2 bound to the approved payload', async () => {
  const v = await input(), mcp = new PersonalAssistantMcpServer(control, owner)
  for (
    const [name, tier] of Object.entries({
      web_fetch: 0,
      github_repo_inspect: 0,
      web_search: 0,
      research_batch_ingest: 1,
      opportunity_matrix_rank: 1,
      watch_list: 0,
      watch_create: 1,
      watch_check_now: 1,
      routine_create: 1,
      venture_launch: 2,
    })
  ) {
    expect(getNativeToolSpec(name)?.tier).toBe(tier as 0 | 1 | 2)
  }
  for (
    const [domain, names] of [['research', ['research.batch_ingest', 'research.opportunity_matrix']], ['watch', [
      'watch.list',
      'watch.create',
      'watch.check',
    ]], ['venture', ['venture.preview', 'venture.launch']]] as const
  ) {
    expect(mcp.search(owner, { domain }).actions.map((d) => d.action)).toEqual(expect.arrayContaining([...names]))
  }
  const args = ['venture', 'preview', '--matrix-ref', v.matrix_ref, '--candidate-id', v.candidate_id]
  for (const mode of [[], ['--agent'], ['--json']]) {
    expect((await executeCliArgs([...args, ...mode], control, owner)).exitCode).toBe(0)
  }
  const cli = await executeCliArgs(
    [
      'watch',
      'create',
      '--display-name',
      'Notice',
      '--kind',
      'url_diff',
      '--url',
      'https://example.org',
      '--on-change',
      '{"outbound_webhook_url":"https://example.org/private-hook"}',
      '--json',
    ],
    control,
    owner,
  )
  expect(cli.exitCode).toBe(0)
  expect(cli.stdout).not.toContain('private-hook')
  expect((await executeCliArgs(['watch', 'list', '--agent'], control, owner)).stdout).toContain('fact.total=1')
  const ctx = { control, owner, botRef: 'pilot', threadKey: 'pilot' },
    params = { ...v, confirmed: true, idempotency_key: 'native' }
  const pending = await executeNativeTool(ctx, 'venture_launch', params)
  const gate = JSON.parse(pending.content)
  expect(pending.status).toBe('approval_required')
  const intent = control.store.actionIntents.get(gate.intent_ref)!
  expect(intent.risk_tier).toBe(2)
  expect(control.store.ventures.size).toBe(0)
  control.approveActionIntent(owner, intent.resource_id, {
    decision: 'approve',
    intent_revision: intent.revision,
    payload_digest: intent.payload_digest,
  })
  expect(
    (await executeNativeTool(ctx, 'venture_launch', {
      ...params,
      intent_digest: intent.payload_digest,
      create_team: false,
    })).status,
  ).toBe('approval_required')
  const launch = await executeNativeTool(ctx, 'venture_launch', { ...params, intent_digest: intent.payload_digest })
  expect(launch.status).toBe('ok')
  expect(control.store.ventures.size).toBe(1)
})
test('all seven official packs validate and expose the four commercial pack IDs', () => {
  expect(OFFICIAL_LARES_PACKS.map((p) => LaresPackSchema.parse(p).pack_id)).toEqual(
    expect.arrayContaining([
      'pack_side_hustle_scout',
      'pack_price_deal_sentinel',
      'pack_remote_job_radar',
      'pack_quant_data_brief',
    ]),
  )
  expect(new Set(OFFICIAL_LARES_PACKS.map((p) => p.pack_id)).size).toBe(7)
})

test('acknowledged launches can be replayed from a new control plane opened on PGlite', async () => {
  const db = await createPgliteAssistantDb('memory://')
  control.dispose()
  try {
    const store = await PostgresStore.open(db.db, owner)
    control = new ControlPlane(store)
    const params = { ...await input(), confirmed: true }
    const first = await launchVenture(control, owner, params, 'persist')
    const reopened = new ControlPlane(await PostgresStore.open(db.db, owner))
    try {
      expect(await launchVenture(reopened, owner, params, 'persist')).toEqual(first)
      expect(reopened.store.ventures.size).toBe(1)
      expect(reopened.store.watchRules.has(first.watch_refs[0]!)).toBe(true)
      expect(reopened.store.researchBundles.size).toBe(1)
      expect(reopened.artifacts.require(owner, first.artifact_ref).content).toMatchObject({
        text: expect.stringContaining('## Execution plan'),
      })
    } finally {
      reopened.dispose()
    }
  } finally {
    await db.close()
  }
}, 20000)
