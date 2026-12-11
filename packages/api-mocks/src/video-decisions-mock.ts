import {
  DECISION_EVALUATION_SCHEMA,
  DECISION_STATUS_SCHEMA,
  DecisionEvaluateRequestSchema,
  type DecisionResultItem,
  GEMINI_DECISION_MODEL,
  GEMINI_DECISIONS_API as core,
  VIDEO_CUT_PLAN_SCHEMA,
  VIDEO_CUT_PRESETS_SCHEMA,
  VIDEO_DECISIONS_API as api,
  type VideoCutAnalyzeRequest,
  VideoCutAnalyzeRequestSchema,
  type VideoCutDecisionItem,
  VideoCutExecuteRequestSchema,
  type VideoCutExecutionReceipt,
  type VideoCutPlan,
  VideoCutRulingRequestSchema,
} from '@pa/contracts'
import { isMockRequested } from '@pa/api-client/mock-mode'

const at = '2026-12-01T10:00:00.000Z'
const fixture = [
  ['Start with the finished result.', 'cold_open_hook', 0.96],
  ['Introduce the workshop.', 'a_roll', 0.92],
  ['Repeat the introduction after a pause.', 'filler_cut', 0.12],
  ['Show the first assembly step.', 'b_roll', 0.9],
  ['Hold the focus pull on the tool.', 'b_roll', 0.61],
  ['Explain the difficult joint.', 'a_roll', 0.89],
  ['Reset the microphone.', 'filler_cut', 0.08],
  ['Show the alternative angle.', 'b_roll', 0.69],
  ['Reveal the completed build.', 'payoff', 0.94],
  ['Wait for the second take.', 'filler_cut', 0.18],
] as const
const rubricKeys = {
  talking_head_tight: [
    'keep',
    'is_dead_air_or_filler',
    'is_hook_candidate',
    'is_technical_reject',
    'segment_role',
    'delivery_clarity',
    'retention_energy',
  ],
  short_form_retention: [
    'keep',
    'is_first_3s_hook',
    'needs_caption_emphasis',
    'is_visual_artifact',
    'shot_role',
    'recommended_transition',
    'recommended_speed',
    'visual_impact',
    'pacing_momentum',
  ],
  vlog_highlights: [
    'keep',
    'is_redundant_take',
    'is_establishing_shot',
    'is_unsteady_or_blurry',
    'story_beat',
    'composition_craft',
    'emotional_resonance',
  ],
  custom: ['keep'],
}
function update(plan: VideoCutPlan) {
  const s = plan.summary
  for (const seg of plan.segments) {
    seg.zone = seg.human_override
      ? seg.human_override === 'cut' ? 'auto_cut' : 'auto_keep'
      : seg.confidence < plan.confidence_threshold
      ? 'needs_you'
      : seg.keep_prob >= 0.65
      ? 'auto_keep'
      : 'auto_cut'
    seg.effective_action = seg.human_override ??
      (seg.zone === 'auto_cut' ? 'cut' : seg.shot_role === 'cold_open_hook' ? 'hook' : 'keep')
  }
  s.auto_keep_count = plan.segments.filter((i) => i.zone === 'auto_keep').length
  s.needs_you_count = plan.segments.filter((i) => i.zone === 'needs_you').length
  s.auto_cut_count = plan.segments.length - s.auto_keep_count - s.needs_you_count
  s.kept_duration_s = plan.segments.filter((i) => i.zone === 'auto_keep').reduce((n, i) => n + i.duration_s, 0)
  s.reduction_pct = 100 * (1 - s.kept_duration_s / s.source_duration_s)
  plan.status = s.needs_you_count ? 'needs_ruling' : 'ready'
}
function demo(owner: string, ref: string, input?: VideoCutAnalyzeRequest): VideoCutPlan {
  const segments = fixture.map(([text, role, prob], i): VideoCutDecisionItem => ({
    segment_id: 'seg_' + i,
    index: i,
    source_ref: input?.source.kind === 'local_file' ? input.source.path : 'workshop.mp4',
    start_s: i * 6,
    end_s: (i + 1) * 6,
    duration_s: 6,
    transcript_excerpt: text,
    zone: 'needs_you',
    effective_action: 'keep',
    order_index: i,
    keep_prob: prob,
    confidence: i === 4 || i === 7 ? 0.72 : 0.95,
    shot_role: role,
    reason: text,
    scores: { hook_power: i === 0 ? 5 : 2 },
    flags: { is_dead_air: role === 'filler_cut' },
    edit_hints: { transition: 'none', speed_hint: 'normal_1x', caption_emphasis: i === 0 },
    zoom_rescored: false,
  }))
  const plan: VideoCutPlan = {
    schema: VIDEO_CUT_PLAN_SCHEMA,
    plan_ref: ref,
    owner_ref: owner,
    title: input?.title ?? 'Workshop build highlights',
    source: input?.source ?? { kind: 'editroom_project', project_title: 'Workshop' },
    preset_id: input?.preset_id ?? 'short_form_retention',
    status: 'draft',
    confidence_threshold: input?.confidence_threshold ?? 0.85,
    model: GEMINI_DECISION_MODEL,
    version: 1,
    summary: {
      total_segments: 10,
      auto_keep_count: 0,
      auto_cut_count: 0,
      needs_you_count: 0,
      source_duration_s: 60,
      kept_duration_s: 0,
      reduction_pct: 0,
      zoom_rescored_count: 0,
      estimated_input_tokens: 3000,
      estimated_output_tokens: 0,
      estimated_cost_usd: 0.0003,
    },
    segments,
    execution_receipts: [],
    created_at: at,
    updated_at: at,
  }
  update(plan)
  return plan
}
const error = (status: number, code: string) =>
  Response.json({ error: { code, message: code.replaceAll('_', ' ') } }, { status })

export function createVideoDecisionsMock(search?: string) {
  const owners = new Map<string, Map<string, VideoCutPlan>>()
  const replays = new Map<string, { digest: string; value: unknown }>()
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response | undefined> => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost')
    if (!isMockRequested(search ?? (url.searchParams.has('mode') ? url.search : undefined))) return
    const path = url.pathname
    if (path !== core.status && path !== core.evaluate && path !== api.list && !path.startsWith(api.list + '/')) {
      return
    }
    const req = new Request(input instanceof Request ? input : url, init)
    const owner = req.headers.get('x-user-ref') ?? 'mock'
    let plans = owners.get(owner)
    if (!plans) {
      const first = demo(owner, 'cut_demo')
      plans = new Map([[first.plan_ref, first]])
      owners.set(owner, plans)
    }
    const parts = path.slice(api.list.length + 1).split('/')
    const plan = plans.get(decodeURIComponent(parts[0]))
    if (req.method === 'GET') {
      if (path === core.status) {
        return Response.json({
          schema: DECISION_STATUS_SCHEMA,
          model: GEMINI_DECISION_MODEL,
          ready: true,
          source: 'byok_google',
          key_hint: '••••demo',
          base_url: 'https://gemini.invalid/v1beta',
          max_questions_per_pass: 1000,
          input_price_per_m_usd: 0.1,
          output_tokens_billed: 0,
          vertical_media_enabled: true,
          editroom_mcp_connected: true,
          ffmpeg_available: true,
        })
      }
      if (path === api.list) return Response.json({ items: [...plans.values()], total: plans.size })
      if (path === api.presets) {
        return Response.json({
          schema: VIDEO_CUT_PRESETS_SCHEMA,
          presets: Object.entries(rubricKeys).map(([id, keys]) => ({
            id,
            name: id.replaceAll('_', ' '),
            tagline: 'Edit with ' + id.replaceAll('_', ' '),
            description: 'Score candidate segments against the selected rubric.',
            default_confidence_threshold: 0.85,
            questions_per_segment: keys.length,
            max_segments_per_batch: Math.floor(1000 / keys.length),
            target_shape: id === 'short_form_retention' ? 'vertical' : 'original',
            target_loudness_lufs: -14,
            rubric_keys: keys,
          })),
        })
      }
      return plan && parts.length === 1 ? Response.json(plan) : error(404, 'plan_not_found')
    }
    if (req.method !== 'POST') return error(405, 'method_not_allowed')
    if (parts.length === 2 && parts[1] === 'reconcile') {
      return !plan
        ? error(404, 'plan_not_found')
        : plan.status === 'unknown'
        ? Response.json(plan)
        : error(409, 'invalid_state')
    }
    const key = req.headers.get('idempotency-key')
    if (!key?.trim()) return error(400, 'idempotency_key_required')
    const raw = await req.json().catch(() => null)
    const scope = JSON.stringify([owner, path, key]), digest = JSON.stringify([req.headers.get('if-match'), raw])
    const saved = replays.get(scope)
    if (saved) return saved.digest === digest ? Response.json(saved.value) : error(409, 'idempotency_conflict')
    let value: unknown
    if (path === core.evaluate) {
      const v = DecisionEvaluateRequestSchema.safeParse(raw)
      if (!v.success) return error(400, 'invalid_argument')
      const results = Object.fromEntries(
        Object.entries(v.data.questions).map(([name, q]): [string, DecisionResultItem] => {
          if (q.type === 'noul') return [name, { type: 'noul', noul: 0.9, confidence: 0.9 }]
          const keys = Object.keys(q.criteria)
          const probabilities = Object.fromEntries(keys.map((k, i) => [k, i === 0 ? 1 : 0]))
          return [
            name,
            q.type === 'choice'
              ? { type: 'choice', choice: keys[0], probabilities, confidence: 1 }
              : { type: 'score', score: Number(keys[0]) || 0, probabilities, confidence: 1 },
          ]
        }),
      )
      value = {
        schema: DECISION_EVALUATION_SCHEMA,
        model: v.data.model ?? GEMINI_DECISION_MODEL,
        outcome: 'ok',
        results,
        usage: {
          prompt_token_count: 100,
          candidates_token_count: 0,
          total_token_count: 100,
          estimated_cost_usd: 0.00001,
        },
        batches: 1,
        latency_ms: 1,
        created_at: at,
      }
    } else if (path === api.analyze) {
      const v = VideoCutAnalyzeRequestSchema.safeParse(raw)
      if (!v.success || (v.data.preset_id === 'custom' && !Object.keys(v.data.custom_rubric ?? {}).length)) {
        return error(400, 'invalid_argument')
      }
      const fresh = demo(owner, 'cut_demo_' + (plans.size + 1), v.data)
      plans.set(fresh.plan_ref, fresh)
      value = fresh
    } else if (!plan || parts.length !== 2) return error(404, 'plan_not_found')
    else if (parts[1] === 'ruling') {
      const v = VideoCutRulingRequestSchema.safeParse(raw)
      if (
        !v.success || new Set(v.data.rulings.map((r) => r.segment_id)).size !== v.data.rulings.length ||
        v.data.rulings.some((r) => !plan.segments.some((s) => s.segment_id === r.segment_id))
      ) return error(400, 'invalid_ruling')
      const version = req.headers.get('if-match')
      if (version && ![String(plan.version), '"' + plan.version + '"'].includes(version)) {
        return error(409, 'stale_version')
      }
      if (!['needs_ruling', 'ready'].includes(plan.status)) return error(409, 'invalid_state')
      const moved = v.data.rulings.filter((r) => r.order_index !== undefined).sort((a, b) =>
        a.order_index! - b.order_index!
      )
      if (new Set(moved.map((r) => r.order_index)).size !== moved.length) return error(400, 'invalid_ruling')
      const order = plan.segments.filter((s) => !moved.some((r) => r.segment_id === s.segment_id)).sort((a, b) =>
        a.order_index - b.order_index
      )
      for (const r of moved) {
        order.splice(
          r.order_index!,
          0,
          plan.segments.find((s) => s.segment_id === r.segment_id)!,
        )
      }
      order.forEach((s, i) => {
        s.order_index = i
      })
      for (const r of v.data.rulings) {
        const s = plan.segments.find((i) => i.segment_id === r.segment_id)!
        s.human_override = r.action
        s.human_note = r.note
      }
      plan.confidence_threshold = v.data.confidence_threshold ?? plan.confidence_threshold
      update(plan)
      plan.version++
      value = plan
    } else if (parts[1] === 'execute') {
      const v = VideoCutExecuteRequestSchema.safeParse(raw)
      if (!v.success) return error(400, 'invalid_argument')
      const expected = req.headers.get('if-match')
      if (expected && ![String(plan.version), '"' + plan.version + '"'].includes(expected)) {
        return error(409, 'stale_version')
      }
      if (!v.data.confirmed) return error(403, 'confirmation_required')
      if (!['ready', 'executed'].includes(plan.status)) return error(409, 'invalid_state')
      const kept = plan.segments.filter((s) => s.effective_action !== 'cut').sort((a, b) =>
        a.order_index - b.order_index
      )
      if (!kept.length) return error(409, 'empty_cut')
      const target = v.data.target
      if (target === 'editroom_mcp' && plan.execution_receipts.some((r) => r.target === target)) {
        return error(409, 'already_executed')
      }
      const receipt: VideoCutExecutionReceipt = {
        target,
        execution_ref: 'demo_exec_' + plan.plan_ref + '_' + plan.version,
        status: 'succeeded',
        idempotency_key: key,
        applied_clip_ids: [],
        reconcile_required: false,
        executed_at: at,
      }
      if (target === 'editroom_mcp') {
        receipt.applied_clip_ids = kept.map((s) => 'clip_' + s.segment_id)
        receipt.undo_hint = 'editroom.history'
      }
      if (target === 'ffmpeg_mp4') receipt.output_artifact_ref = 'art_mock_roughcut'
      if (target === 'fcpxml') {
        receipt.fcpxml_content =
          '<fcpxml version="1.11"><resources><format id="r1" name="FFVideoFormat1080p30" frameDuration="1/30s" width="1920" height="1080"/><asset id="r2" start="0s" duration="60s" hasVideo="1" format="r1"><media-rep kind="original-media" src="file:///Workshop.mp4"/></asset></resources><library><event name="Mock"><project name="Demo"><sequence format="r1" duration="' +
          kept.length * 6 + 's"><spine>' + kept.map((s, i) =>
            '<asset-clip ref="r2" name="' + s.segment_id + '" offset="' + i * 6 + 's" start="' + s.start_s +
            's" duration="' + s.duration_s + 's"/>'
          ).join('') + '</spine></sequence></project></event></library></fcpxml>'
      }
      if (target === 'edl') {
        receipt.edl_content = 'TITLE: Demo\nFCM: NON-DROP FRAME\n' + kept.map((s, i) =>
          [
            String(i + 1).padStart(3, '0'),
            'AX V C',
            ...([s.start_s, s.end_s, i * 6, (i + 1) * 6].map((t) =>
              '00:' + String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0') + ':00'
            )),
          ].join(' ')
        ).join('\n')
      }
      plan.execution_receipts.push(receipt)
      plan.status = 'executed'
      plan.version++
      value = receipt
    } else return error(404, 'not_found')
    replays.set(scope, { digest, value: structuredClone(value) })
    return Response.json(value)
  }
}
