import {
  LARES_PANE_DECK_KINDS,
  type AmbientHudView,
  type CommerceEntitlementPayload,
  type CommerceQuotePayload,
  type CrewSessionView,
  type HostedWebAppView,
  type LaresBillingMode,
  type LaresCloudTier,
  type LaresExecutionLane,
  type LaresQuoteOperation,
  type LaresShotSlotKind,
  type MediaCandidateView,
  type MediaJobView,
  type ProactiveDraftView,
  type ProactiveScanView,
  type ScenarioMatrixView,
  type SkillifyResultView,
  type ThreadPaneDeckView,
} from '@pa/contracts'
import {
  LaresV4ApiError,
  type CreateCrewSessionInput,
  type LaresV4Transport,
  type PublishWebAppInput,
  type SubmitMediaJobInput,
  type SubmitSkillifyInput,
  type VerifyCommercePacksInput,
  type VerifyCommercePacksResult,
} from '@pa/api-client/lares-v4-api'

const NOW = '2026-11-14T08:00:00Z'

const MOCK_MATRIX: ScenarioMatrixView[] = [
  {
    scenario_id: 'lares-scenario-manga-drama',
    readiness: 'first-support',
    playbook_id: 'manga-drama-crew',
    recommended_pane: 'storyboard_cast',
    target_user: '独立漫剧创作者与短剧工作室',
    job_to_be_done: '先冻结主角三视图锚点，再逐镜生成静态分镜与图生视频，杜绝第 4 镜人物漂移',
    paid_hypothesis: '高频三候选生图与闲时半价批量渲染',
    required_artifacts: ['episode_brief', 'character_anchor_refs', 'storyboard_shots'],
    gate_checks: ['lead_character_anchor_frozen', 'commerce_credit_preflight', 'continuity_verifier'],
    review_evidence: ['CharacterAnchorSheet', 'ShotCandidateStrip', 'MediaJobReceipt'],
    export_or_handoff: ['Artifact(video/mp4)', 'solocut_bundle:<project>:<episode>'],
  },
  {
    scenario_id: 'lares-scenario-screenplay',
    readiness: 'first-support',
    playbook_id: 'script-writers-room',
    recommended_pane: 'script_outline_diff',
    target_user: '编剧、脚本策划与深度写作者',
    job_to_be_done: '按分场节拍拆解与块级 Hunk Diff 逐段审稿，一键沉淀个人口味与 SOP',
    paid_hypothesis: '长上下文记忆库与编剧室成团模板',
    required_artifacts: ['beat_sheet', 'canvas_doc_ref'],
    gate_checks: ['human_hunk_review_before_canonical'],
    review_evidence: ['CanvasCollabHunks', 'TasteRuleCandidate'],
    export_or_handoff: ['auctra_screenplay_revision', 'pinax_note_proposal'],
  },
  {
    scenario_id: 'lares-scenario-office-autopilot',
    readiness: 'first-support',
    playbook_id: 'executive-office-loop',
    recommended_pane: 'live_webapp_sandbox',
    target_user: '知识工作者与独立顾问',
    job_to_be_done: '盯梢到期承诺与日程信号，主动起草跟进预案或受控数据看板',
    paid_hypothesis: '常驻事件盯梢与托管沙箱看板配额',
    required_artifacts: ['proactive_draft_ref', 'grounded_context_pack'],
    gate_checks: ['daily_budget_guard', 'sensitive_egress_preflight'],
    review_evidence: ['ProactiveDraftReceipt', 'SandboxAppBundleDigest'],
    export_or_handoff: ['HostedArtifactSite'],
  },
]

const BASE_CREDITS: Record<LaresQuoteOperation, number> = {
  image_single: 10,
  image_compare_3: 26,
  video_t2v: 60,
  video_i2v: 80,
  audio_tts: 6,
  audio_sfx: 5,
  drama_crew_batch: 160,
  hosted_webapp: 8,
}

export class MockLaresV4Transport implements LaresV4Transport {
  readonly mode = 'mock' as const
  private readonly sonoraReady: boolean
  private seq = 10

  constructor(options: { sonoraReady?: boolean } = {}) {
    this.sonoraReady = options.sonoraReady !== false
  }
  private skillifyCache = new Map<string, { payloadKey: string; result: SkillifyResultView }>()
  private mediaIdem = new Map<string, { payloadKey: string; jobRef: string }>()
  private siteIdem = new Map<string, { payloadKey: string; siteRef: string }>()

  private ent: CommerceEntitlementPayload = {
    schema: 'assistant.commerce_entitlement.v1',
    owner_ref: 'yeisme',
    billing_mode: 'self_hosted_byok',
    tier: 'pro',
    ledger_state: 'ready',
    quotas: {
      concurrent_runs: null,
      hosted_sites: 12,
      cloud_watchers: 8,
      max_video_resolution: '1080p',
      max_video_duration_s: 15,
      pro_packs: true,
    },
    credits: {
      available_total: null,
      daily_refresh_balance: null,
      monthly_fast_balance: null,
      topup_balance: null,
      settled_spend_usd: null,
      off_peak_discount_pct: 50,
    },
    verified_pack_ids: ['pack_manga_studio_v1'],
    revision: 1,
    updated_at: NOW,
  }

  private drafts: ProactiveDraftView[] = [
    {
      schema: 'assistant.proactive_draft.v1',
      draft_ref: 'pdraft_mock_01',
      bot_ref: 'bot_hermes_steward',
      trigger_kind: 'commitment_due',
      source_ref: 'cmt_weekly_review_01',
      title: '主动跟进：周五前核对季度路线图承诺',
      proposed_message: '检测到承诺事项将在 2 小时内到期，已起草进度核对清单，采纳后将转为优先跟进任务。',
      suggested_action: 'dispatch_followup_run',
      status: 'pending',
      revision: 1,
      created_at: NOW,
      updated_at: NOW,
    },
    {
      schema: 'assistant.proactive_draft.v1',
      draft_ref: 'pdraft_mock_02',
      bot_ref: 'bot_research_lead',
      trigger_kind: 'unsettled_observation',
      source_ref: 'obs_competitor_scan_02',
      title: '主动简报：竞品多栏工作区新动态三步摘要',
      proposed_message: '根据最新观察信号整理了对比要点，采纳后将沉淀为待办审阅项。',
      suggested_action: 'convert_to_todo',
      status: 'pending',
      revision: 1,
      created_at: NOW,
      updated_at: NOW,
    },
  ]

  private jobs: MediaJobView[] = [
    {
      schema: 'assistant.media_job.v1',
      job_ref: 'mjob_mock_compare_01',
      kind: 'image',
      route: 'eikona',
      mode: 'compare_3',
      lane: 'fast',
      status: 'succeeded',
      reconcile_required: false,
      unlocked_for_resubmit: false,
      model_ref: 'openai/gpt-image-2.5-sunburst',
      prompt: '赛博雨夜茶馆女主林夏三视图角色设定，高对比电影光',
      size: '1152x2048',
      aspect_ratio: '9:16',
      quality: 'high',
      reference_uris: [],
      bot_ref: 'bot_hermes_steward',
      candidates: [
        { candidate_id: 'cand_1', index: 1, artifact_ref: 'art_img_dawn_01', adopted: false },
        { candidate_id: 'cand_2', index: 2, artifact_ref: 'art_img_fractal_02', adopted: true },
        { candidate_id: 'cand_3', index: 3, artifact_ref: 'art_img_card_03', adopted: false },
      ],
      artifact_refs: ['art_img_dawn_01', 'art_img_fractal_02', 'art_img_card_03'],
      credits_charged: 0,
      receipt_ref: 'rcpt_media_mock_01',
      revision: 2,
      created_at: NOW,
      updated_at: NOW,
    },
    {
      schema: 'assistant.media_job.v1',
      job_ref: 'mjob_mock_unknown_02',
      kind: 'video_i2v',
      route: 'scaena_shot',
      mode: 'single',
      lane: 'off_peak',
      status: 'unknown',
      reconcile_required: true,
      unlocked_for_resubmit: false,
      model_ref: 'aigora/seedance-2.5-flash',
      prompt: '产品发布演示片头：极简桌面工作台与多智能体协同动效预览',
      error_message: '上游响应超时，结果未知；请先执行单步对账确认是否已落盘。',
      size: '720x1280',
      aspect_ratio: '9:16',
      quality: 'high',
      duration_s: 5,
      resolution: '720p',
      reference_uris: ['eikona://artifact/cand_2'],
      bot_ref: 'bot_hermes_steward',
      candidates: [],
      artifact_refs: [],
      credits_charged: 40,
      receipt_ref: 'rcpt_media_mock_02',
      revision: 1,
      created_at: NOW,
      updated_at: NOW,
    },
  ]

  private crews: CrewSessionView[] = [
    {
      schema: 'assistant.crew_session.v1',
      session_ref: 'crew_mock_drama_01',
      scenario_id: 'lares-scenario-manga-drama',
      playbook_id: 'manga-drama-crew',
      title: '《雨夜茶馆》第 1 集分镜剧组',
      thread_kind: 'bot',
      thread_ref: 'bot_hermes_steward',
      project_ref: 'proj_rain_teahouse',
      episode_ref: 'ep_01',
      status: 'active',
      character_anchors: [
        { anchor_id: 'anchor_lead_lin', name: '林夏（女主）', role: 'lead', frozen: false },
        { anchor_id: 'anchor_loc_teahouse', name: '老街茶馆内景', role: 'location', reference_uri: 'eikona://artifact/loc_01', frozen: true, frozen_at: NOW },
      ],
      shots: [
        {
          shot_id: 'shot_01',
          order: 1,
          beat_title: '雨夜推门',
          dialogue: '这么晚了，茶还没凉。',
          camera_note: '中近景缓推，浅景深',
          character_anchor_ids: ['anchor_lead_lin', 'anchor_loc_teahouse'],
          still_artifact_ref: 'art_img_dawn_01',
          status: 'still_ready',
          revision: 1,
          slot_revisions: { still_frame: 1, video_clip: 1, voiceover: 1, dialogue: 1 },
        },
        {
          shot_id: 'shot_02',
          order: 2,
          beat_title: '牌桌对峙',
          dialogue: '把账本交出来，我们两清。',
          camera_note: '越肩正反打',
          character_anchor_ids: ['anchor_lead_lin'],
          status: 'draft',
          revision: 1,
          slot_revisions: { still_frame: 1, video_clip: 1, voiceover: 1, dialogue: 1 },
        },
      ],
      beats: [
        { beat_id: 'beat_1', title: '开场悬念', summary: '雨夜茶馆神秘访客推门', status: 'accepted' },
        { beat_id: 'beat_2', title: '核心冲突', summary: '旧账本引出幕后交易', status: 'drafted' },
      ],
      revision: 1,
      created_at: NOW,
      updated_at: NOW,
    },
  ]

  private sites: HostedWebAppView[] = [
    {
      schema: 'assistant.hosted_webapp.v1',
      site_ref: 'site_mock_kpi_01',
      thread_key: 'bot:bot_research_lead',
      title: '本周投放转化沙箱看板',
      state: 'active',
      iframe_sandbox: 'allow-scripts',
      allow_same_origin: false,
      compiled_html: '<!doctype html><html><body style="font-family:sans-serif;padding:12px"><h4>受控只读看板</h4><pre id="feed">等待数据注入…</pre><script>window.addEventListener("message",function(e){if(e.data&&e.data.channel==="lares:data-feed"){document.getElementById("feed").textContent=JSON.stringify(e.data.payload,null,2)}})</script></body></html>',
      data_feed: { ctr: '4.8%', conversion: 128, status: 'healthy' },
      post_message_envelope: {
        channel: 'lares:data-feed',
        payload: { ctr: '4.8%', conversion: 128, status: 'healthy' },
      },
      bundle_digest: 'sha256:mock_site_digest_01',
      created_at: NOW,
      updated_at: NOW,
    },
  ]

  async listProactiveDrafts(): Promise<ProactiveDraftView[]> {
    return this.drafts.map((d) => ({ ...d }))
  }

  async scanProactiveDrafts(input: { space_ref?: string; bot_ref?: string } = {}): Promise<ProactiveScanView> {
    const ref = `pdraft_mock_${++this.seq}`
    const created: ProactiveDraftView = {
      schema: 'assistant.proactive_draft.v1',
      draft_ref: ref,
      bot_ref: input.bot_ref ?? 'bot_hermes_steward',
      ...(input.space_ref ? { space_ref: input.space_ref } : {}),
      trigger_kind: 'watcher_signal',
      source_ref: `sig_${this.seq}`,
      title: '主动巡检：昨日收件箱未归档附件整理建议',
      proposed_message: '发现 2 份未打标签的研究纪要，采纳后自动归入资料库并建立待办核对。',
      suggested_action: 'convert_to_todo',
      status: 'pending',
      revision: 1,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }
    this.drafts = [created, ...this.drafts]
    return { status: 'scanned', remaining_space_units: 840, created_drafts: [created] }
  }

  async decideProactiveDraft(draftRef: string, decision: 'accept' | 'dismiss'): Promise<ProactiveDraftView> {
    const idx = this.drafts.findIndex((d) => d.draft_ref === draftRef)
    if (idx < 0) throw new LaresV4ApiError(404, 'not_found', '未找到对应主动草稿。')
    const cur = this.drafts[idx]!
    const next: ProactiveDraftView = {
      ...cur,
      status: decision === 'accept' ? 'accepted' : 'dismissed',
      revision: cur.revision + 1,
      updated_at: new Date().toISOString(),
    }
    this.drafts[idx] = next
    return { ...next }
  }

  async skillify(input: SubmitSkillifyInput): Promise<SkillifyResultView> {
    if (!input.idempotencyKey.trim()) {
      throw new LaresV4ApiError(400, 'idempotency_key_required', '缺少幂等键。')
    }
    const payloadKey = JSON.stringify({
      source_kind: input.source_kind,
      source_ref: input.source_ref,
      name: input.name ?? '',
      lesson_rule: input.lesson_rule ?? '',
      create_prompt_app: Boolean(input.create_prompt_app),
    })
    const hit = this.skillifyCache.get(input.idempotencyKey)
    if (hit) {
      if (hit.payloadKey !== payloadKey) {
        throw new LaresV4ApiError(409, 'idempotency_conflict', '同一幂等键不能绑定不同的 Skillify 参数。')
      }
      return { ...hit.result, replayed: true }
    }
    const title = (input.name?.trim() || `SOP · ${input.source_ref}`).slice(0, 80)
    const steps = [
      '读取上下文与输入约束（只读预检）',
      '按声明式检查单生成结构化初稿并保留引用溯源',
      '提交人类裁决确认后再触发外部交付',
    ]
    const result: SkillifyResultView = {
      schema: 'assistant.skillify_result.v1',
      replayed: false,
      title,
      skill_markdown: `---\nname: ${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'custom-sop'}\n---\n\n# ${title}\n\n1. ${steps.join('\n2. ')}\n`,
      steps,
      manifest_digest: `sha256:skill_${++this.seq}`,
      executable_code: false,
      ...(input.create_prompt_app ? { prompt_app_ref: `app_skill_${this.seq}` } : {}),
      ...(input.lesson_rule?.trim() ? { taste_rule_ref: `taste_${this.seq}` } : {}),
    }
    this.skillifyCache.set(input.idempotencyKey, { payloadKey, result })
    return result
  }

  async ambientHud(_spaceRef?: string): Promise<AmbientHudView> {
    const unknownJobs = this.jobs.filter((j) => j.status === 'unknown' || j.reconcile_required).length
    return {
      grounding: {
        active_memory_count: 6,
        temporal_fact_count: 4,
        contested_fact_count: 0,
        pinax_linked: true,
      },
      budget_and_credits: {
        billing_mode: this.ent.billing_mode,
        tier: this.ent.tier,
        available_credits: this.ent.credits.available_total,
        space_remaining_units: 840,
        settled_spend_usd: this.ent.credits.settled_spend_usd,
      },
      agent_team_pulse: {
        active_runs: 2,
        max_depth_active: 1,
        waiting_approvals: 1,
        unknown_reconcile_runs: unknownJobs,
        auto_turn_cap: 4,
      },
      ecosystem_readiness: {
        eikona: 'configured_gateway',
        aigora_video: 'configured_gateway',
        scaena: 'ready',
        sonora: this.sonoraReady ? 'ready' : 'optional_cli_missing',
        auctra: 'ready',
        pinax: 'ready',
        drivebridge: 'optional_cli_missing',
      },
    }
  }

  async threadPaneDeck(kind: 'bot' | 'team', ref: string, spaceRef?: string): Promise<ThreadPaneDeckView> {
    const key = `${kind}:${ref}`
    const drama = this.crews.find((c) => c.thread_kind === kind && c.thread_ref === ref && c.scenario_id === 'lares-scenario-manga-drama')
    const script = this.crews.find((c) => c.thread_kind === kind && c.thread_ref === ref && c.scenario_id === 'lares-scenario-screenplay')
    const site = this.sites.find((s) => s.thread_key === key && s.state === 'active')
    const hud = await this.ambientHud(spaceRef)

    if (drama) {
      return {
        schema: 'assistant.pane_deck.v1',
        thread: { kind, ref, key },
        recommended_pane: 'storyboard_cast',
        available_panes: [...LARES_PANE_DECK_KINDS],
        mounted_pane: {
          kind: 'storyboard_cast',
          session_ref: drama.session_ref,
          title: drama.title,
          character_anchors: drama.character_anchors,
          shots: drama.shots,
          solocut_bundle_ref: drama.solocut_bundle_ref ?? null,
        },
        ambient_hud: hud,
        locked: false,
      }
    }
    if (script) {
      return {
        schema: 'assistant.pane_deck.v1',
        thread: { kind, ref, key },
        recommended_pane: 'script_outline_diff',
        available_panes: [...LARES_PANE_DECK_KINDS],
        mounted_pane: {
          kind: 'script_outline_diff',
          session_ref: script.session_ref,
          title: script.title,
          beats: script.beats,
          writeback_requires_tier2: true,
        },
        ambient_hud: hud,
        locked: false,
      }
    }
    if (site) {
      return {
        schema: 'assistant.pane_deck.v1',
        thread: { kind, ref, key },
        recommended_pane: 'live_webapp_sandbox',
        available_panes: [...LARES_PANE_DECK_KINDS],
        mounted_pane: {
          kind: 'live_webapp_sandbox',
          iframe_sandbox: 'allow-scripts',
          allow_same_origin: false,
          post_message_channel: 'lares:data-feed',
          active_site: site,
          total_thread_sites: 1,
        },
        ambient_hud: hud,
        locked: false,
      }
    }
    return {
      schema: 'assistant.pane_deck.v1',
      thread: { kind, ref, key },
      recommended_pane: 'bot_profile_compact',
      available_panes: [...LARES_PANE_DECK_KINDS],
      mounted_pane: {
        kind: 'bot_profile_compact',
        hint: '轻量对话模式：按需发起分镜剧组、剧本审稿或动态看板时将自动切换自适应画布。',
      },
      ambient_hud: hud,
      locked: false,
    }
  }

  async listHostedWebApps(threadKey?: string): Promise<HostedWebAppView[]> {
    return this.sites.filter((s) => !threadKey || s.thread_key === threadKey).map((s) => ({ ...s }))
  }

  async getHostedWebApp(siteRef: string): Promise<HostedWebAppView> {
    const found = this.sites.find((s) => s.site_ref === siteRef)
    if (!found) throw new LaresV4ApiError(404, 'not_found', '未找到沙箱站点。')
    return { ...found }
  }

  async publishHostedWebApp(input: PublishWebAppInput): Promise<{ replayed: boolean; site: HostedWebAppView }> {
    const payloadKey = JSON.stringify({ title: input.title, html: input.html, thread_key: input.thread_key })
    const hit = this.siteIdem.get(input.idempotencyKey)
    if (hit) {
      if (hit.payloadKey !== payloadKey) throw new LaresV4ApiError(409, 'idempotency_conflict', '沙箱发布幂等键冲突。')
      const existing = await this.getHostedWebApp(hit.siteRef)
      return { replayed: true, site: existing }
    }
    const threadKey = input.thread_key ?? `${input.thread_kind ?? 'bot'}:${input.thread_ref ?? 'bot_hermes_steward'}`
    const feed = input.data_feed ?? {}
    const site: HostedWebAppView = {
      schema: 'assistant.hosted_webapp.v1',
      site_ref: `site_mock_${++this.seq}`,
      thread_key: threadKey,
      title: input.title.trim() || '动态数据看板',
      state: 'active',
      iframe_sandbox: 'allow-scripts',
      allow_same_origin: false,
      compiled_html: input.html.replace(/<script[^>]+src=[^>]*><\/script>/gi, ''),
      data_feed: feed,
      post_message_envelope: { channel: 'lares:data-feed', payload: feed },
      bundle_digest: `sha256:site_${this.seq}`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }
    this.sites = [site, ...this.sites]
    this.siteIdem.set(input.idempotencyKey, { payloadKey, siteRef: site.site_ref })
    return { replayed: false, site }
  }

  async updateHostedWebAppFeed(siteRef: string, dataFeed: Record<string, unknown>): Promise<HostedWebAppView> {
    const idx = this.sites.findIndex((s) => s.site_ref === siteRef)
    if (idx < 0) throw new LaresV4ApiError(404, 'not_found', '未找到沙箱站点。')
    const cur = this.sites[idx]!
    const next: HostedWebAppView = {
      ...cur,
      data_feed: dataFeed,
      post_message_envelope: { channel: 'lares:data-feed', payload: dataFeed },
      updated_at: new Date().toISOString(),
    }
    this.sites[idx] = next
    return { ...next }
  }

  async archiveHostedWebApp(siteRef: string): Promise<HostedWebAppView> {
    const idx = this.sites.findIndex((s) => s.site_ref === siteRef)
    if (idx < 0) throw new LaresV4ApiError(404, 'not_found', '未找到沙箱站点。')
    const next: HostedWebAppView = { ...this.sites[idx]!, state: 'archived', updated_at: new Date().toISOString() }
    this.sites[idx] = next
    return { ...next }
  }

  async listMediaJobs(): Promise<MediaJobView[]> {
    return this.jobs.map((j) => ({ ...j, candidates: j.candidates.map((c) => ({ ...c })) }))
  }

  async getMediaJob(jobRef: string): Promise<MediaJobView> {
    const found = this.jobs.find((j) => j.job_ref === jobRef)
    if (!found) throw new LaresV4ApiError(404, 'not_found', '未找到媒体任务。')
    return { ...found, candidates: found.candidates.map((c) => ({ ...c })) }
  }

  async submitMediaJob(input: SubmitMediaJobInput): Promise<{ replayed: boolean; job: MediaJobView; quote?: CommerceQuotePayload }> {
    if (!input.idempotencyKey.trim()) throw new LaresV4ApiError(400, 'idempotency_key_required', '缺少幂等键。')
    if (input.size === '2k' || input.size === '4k') {
      throw new LaresV4ApiError(400, 'invalid_argument', 'GPT Image 2.5 仅接受显式像素尺寸（如 1152x2048），禁止使用 2k。')
    }
    if ((input.reference_uris ?? []).some((u) => u.startsWith('/') || /^[A-Za-z]:\\/.test(u))) {
      throw new LaresV4ApiError(400, 'invalid_argument', '禁止传递本机文件路径，仅接受 eikona://artifact/* 或 art_* 引用。')
    }
    const payloadKey = JSON.stringify({ kind: input.kind, prompt: input.prompt, mode: input.mode ?? 'single', lane: input.lane ?? 'fast' })
    const hit = this.mediaIdem.get(input.idempotencyKey)
    if (hit) {
      if (hit.payloadKey !== payloadKey) throw new LaresV4ApiError(409, 'idempotency_conflict', '同一幂等键载荷不一致。')
      const existing = await this.getMediaJob(hit.jobRef)
      return { replayed: true, job: existing }
    }
    const blocking = this.jobs.find((j) => j.status === 'unknown' && !j.unlocked_for_resubmit && j.kind === input.kind && j.prompt === input.prompt.trim())
    if (blocking) {
      throw new LaresV4ApiError(409, 'reconcile_required', `前序任务 ${blocking.job_ref} 状态未知，请先执行单步对账。`)
    }
    const mode = input.kind === 'image' && input.mode === 'compare_3' ? 'compare_3' : 'single'
    const op: LaresQuoteOperation =
      input.kind === 'image' ? (mode === 'compare_3' ? 'image_compare_3' : 'image_single') : input.kind
    const q = await this.quote({
      operation: op,
      lane: input.lane ?? 'fast',
      quality: input.quality ?? 'high',
      duration_s: input.duration_s,
      resolution: input.resolution,
    })
    if (q.budget_guard_action === 'require_confirm' && !input.confirmed) {
      throw new LaresV4ApiError(409, 'approval_required', '高消耗媒体任务需要先确认报价再提交。')
    }
    const aspect = input.aspect_ratio ?? (input.kind === 'image' ? '9:16' : '16:9')
    const size = input.size ?? (aspect === '9:16' ? '1152x2048' : aspect === '16:9' ? '1792x1024' : '1024x1024')
    const count = mode === 'compare_3' ? 3 : 1
    const candidates: MediaCandidateView[] = Array.from({ length: count }, (_, idx) => ({
      candidate_id: `cand_${idx + 1}`,
      index: idx + 1,
      artifact_ref: `art_mock_${this.seq + idx + 1}`,
      adopted: count === 1 && idx === 0,
    }))
    const job: MediaJobView = {
      schema: 'assistant.media_job.v1',
      job_ref: `mjob_mock_${++this.seq}`,
      kind: input.kind,
      route: input.route ?? (input.kind === 'image' ? 'eikona' : 'aigora_gateway'),
      mode,
      lane: input.lane ?? 'fast',
      status: 'succeeded',
      reconcile_required: false,
      unlocked_for_resubmit: false,
      model_ref: input.model_ref ?? (input.kind === 'image' ? 'openai/gpt-image-2.5-sunburst' : 'aigora/seedance-2.5-flash'),
      prompt: input.prompt.trim(),
      size,
      aspect_ratio: aspect,
      quality: input.quality ?? 'high',
      ...(input.duration_s ? { duration_s: input.duration_s } : {}),
      ...(input.resolution ? { resolution: input.resolution } : {}),
      reference_uris: input.reference_uris ?? [],
      ...(input.bot_ref ? { bot_ref: input.bot_ref } : {}),
      ...(input.team_ref ? { team_ref: input.team_ref } : {}),
      candidates,
      artifact_refs: candidates.map((c) => c.artifact_ref!).filter(Boolean),
      credits_charged: q.effective_credits,
      receipt_ref: `rcpt_media_${this.seq}`,
      revision: 1,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }
    this.jobs = [job, ...this.jobs]
    this.mediaIdem.set(input.idempotencyKey, { payloadKey, jobRef: job.job_ref })
    return { replayed: false, job, quote: q }
  }

  async reconcileMediaJob(jobRef: string): Promise<{ reconciled: boolean; resolution: string; job: MediaJobView }> {
    const idx = this.jobs.findIndex((j) => j.job_ref === jobRef)
    if (idx < 0) throw new LaresV4ApiError(404, 'not_found', '未找到媒体任务。')
    const cur = this.jobs[idx]!
    if (cur.status !== 'unknown' && !cur.reconcile_required) {
      return { reconciled: false, resolution: 'already_settled', job: { ...cur } }
    }
    const next: MediaJobView = {
      ...cur,
      status: 'cancelled',
      reconcile_required: false,
      unlocked_for_resubmit: true,
      credits_charged: 0,
      error_message: '对账确认上游未落盘，预扣积分已退回，现已安全解锁重提。',
      revision: cur.revision + 1,
      updated_at: new Date().toISOString(),
    }
    this.jobs[idx] = next
    return { reconciled: true, resolution: 'confirmed_not_applied', job: { ...next } }
  }

  async adoptMediaCandidate(jobRef: string, candidateId: string): Promise<{ adopted_candidate: MediaCandidateView; job: MediaJobView }> {
    const idx = this.jobs.findIndex((j) => j.job_ref === jobRef)
    if (idx < 0) throw new LaresV4ApiError(404, 'not_found', '未找到媒体任务。')
    const cur = this.jobs[idx]!
    if (!cur.candidates.some((c) => c.candidate_id === candidateId)) {
      throw new LaresV4ApiError(400, 'invalid_argument', '候选编号不存在。')
    }
    const candidates = cur.candidates.map((c) => ({ ...c, adopted: c.candidate_id === candidateId }))
    const next: MediaJobView = { ...cur, candidates, revision: cur.revision + 1, updated_at: new Date().toISOString() }
    this.jobs[idx] = next
    return { adopted_candidate: candidates.find((c) => c.adopted)!, job: { ...next } }
  }

  async scenarioMatrix(): Promise<ScenarioMatrixView[]> {
    return MOCK_MATRIX.map((m) => ({ ...m }))
  }

  async listCrewSessions(filter: { thread_kind?: 'bot' | 'team'; thread_ref?: string } = {}): Promise<CrewSessionView[]> {
    return this.crews
      .filter((c) => (!filter.thread_kind || c.thread_kind === filter.thread_kind) && (!filter.thread_ref || c.thread_ref === filter.thread_ref))
      .map((c) => structuredClone(c))
  }

  async getCrewSession(sessionRef: string): Promise<CrewSessionView> {
    const found = this.crews.find((c) => c.session_ref === sessionRef)
    if (!found) throw new LaresV4ApiError(404, 'not_found', '未找到剧组会话。')
    return structuredClone(found)
  }

  async createCrewSession(input: CreateCrewSessionInput): Promise<CrewSessionView> {
    const playbookId: CrewSessionView['playbook_id'] =
      input.scenario_id === 'lares-scenario-screenplay'
        ? 'script-writers-room'
        : input.scenario_id === 'lares-scenario-office-autopilot'
          ? 'executive-office-loop'
          : 'manga-drama-crew'
    const session: CrewSessionView = {
      schema: 'assistant.crew_session.v1',
      session_ref: `crew_mock_${++this.seq}`,
      scenario_id: input.scenario_id,
      playbook_id: playbookId,
      title: input.title?.trim() || '新建场景剧组',
      ...(input.thread_kind ? { thread_kind: input.thread_kind } : {}),
      ...(input.thread_ref ? { thread_ref: input.thread_ref } : {}),
      ...(input.space_ref ? { space_ref: input.space_ref } : {}),
      project_ref: input.project_ref ?? `proj_${this.seq}`,
      episode_ref: input.episode_ref ?? 'ep_01',
      status: 'active',
      character_anchors:
        input.scenario_id === 'lares-scenario-manga-drama'
          ? [{ anchor_id: 'anchor_lead_1', name: '主角锚点', role: 'lead', frozen: false }]
          : [],
      shots:
        input.scenario_id === 'lares-scenario-manga-drama'
          ? [{
              shot_id: 'shot_01',
              order: 1,
              beat_title: '第 1 镜 · 登场',
              dialogue: '准备开拍。',
              camera_note: '中景平视',
              character_anchor_ids: ['anchor_lead_1'],
              status: 'draft',
              revision: 1,
              slot_revisions: { still_frame: 1, video_clip: 1, voiceover: 1, dialogue: 1 },
            }]
          : [],
      beats: [
        { beat_id: 'beat_1', title: '第一幕 · 立钩子', summary: '开场冲突建立', status: 'drafted' },
        { beat_id: 'beat_2', title: '第二幕 · 反转', summary: '关键线索揭晓', status: 'planned' },
      ],
      revision: 1,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }
    this.crews = [session, ...this.crews]
    return structuredClone(session)
  }

  async freezeCrewAnchor(sessionRef: string, anchorId: string, referenceUri: string): Promise<CrewSessionView> {
    if (!referenceUri.startsWith('eikona://artifact/') && !referenceUri.startsWith('art_')) {
      throw new LaresV4ApiError(400, 'invalid_argument', '角色锚点仅接受 eikona://artifact/* 或 art_* 引用。')
    }
    const idx = this.crews.findIndex((c) => c.session_ref === sessionRef)
    if (idx < 0) throw new LaresV4ApiError(404, 'not_found', '未找到剧组会话。')
    const cur = structuredClone(this.crews[idx]!)
    const anchor = cur.character_anchors.find((a) => a.anchor_id === anchorId)
    if (!anchor) throw new LaresV4ApiError(404, 'not_found', '未找到角色锚点槽位。')
    anchor.reference_uri = referenceUri
    anchor.frozen = true
    anchor.frozen_at = new Date().toISOString()
    cur.revision += 1
    cur.updated_at = new Date().toISOString()
    this.crews[idx] = cur
    return structuredClone(cur)
  }

  async renderCrewBatch(
    sessionRef: string,
    _opts: { lane?: LaresExecutionLane; confirmed?: boolean; idempotencyKey?: string } = {},
  ): Promise<CrewSessionView> {
    const idx = this.crews.findIndex((c) => c.session_ref === sessionRef)
    if (idx < 0) throw new LaresV4ApiError(404, 'not_found', '未找到剧组会话。')
    const cur = structuredClone(this.crews[idx]!)
    const unfrozenLead = cur.character_anchors.find((a) => a.role === 'lead' && !a.frozen)
    if (unfrozenLead) {
      throw new LaresV4ApiError(
        409,
        'character_anchor_unfrozen',
        `主角锚点「${unfrozenLead.name}」尚未冻结三视图参考，已阻断批量渲染以防第 4 镜人物漂移。`,
      )
    }
    cur.shots = cur.shots.map((s) => ({
      ...s,
      status: 'video_ready' as const,
      video_artifact_ref: `art_vid_${s.shot_id}`,
      revision: s.revision + 1,
    }))
    cur.solocut_bundle_ref = `solocut_bundle:${cur.project_ref}:${cur.episode_ref}`
    cur.revision += 1
    cur.updated_at = new Date().toISOString()
    this.crews[idx] = cur
    return structuredClone(cur)
  }

  async rerollCrewShot(
    sessionRef: string,
    shotId: string,
    opts: { slot: LaresShotSlotKind; prompt_override?: string; dialogue_override?: string; confirmed?: boolean },
  ): Promise<{ session: CrewSessionView; media_job?: MediaJobView }> {
    const idx = this.crews.findIndex((c) => c.session_ref === sessionRef)
    if (idx < 0) throw new LaresV4ApiError(404, 'not_found', '未找到剧组会话。')
    const cur = structuredClone(this.crews[idx]!)
    const shot = cur.shots.find((s) => s.shot_id === shotId)
    if (!shot) throw new LaresV4ApiError(404, 'not_found', '未找到分镜槽位。')
    if (opts.dialogue_override) shot.dialogue = opts.dialogue_override
    shot.slot_revisions[opts.slot] = (shot.slot_revisions[opts.slot] ?? 1) + 1
    shot.revision += 1
    if (opts.slot === 'video_clip') shot.status = 'video_ready'
    else if (opts.slot === 'still_frame' && shot.status === 'draft') shot.status = 'still_ready'
    cur.revision += 1
    cur.updated_at = new Date().toISOString()
    this.crews[idx] = cur
    return { session: structuredClone(cur) }
  }

  async entitlement(): Promise<CommerceEntitlementPayload> {
    return structuredClone(this.ent)
  }

  async patchEntitlement(patch: {
    billing_mode?: LaresBillingMode
    tier?: LaresCloudTier
    topup_credits?: number
  }): Promise<CommerceEntitlementPayload> {
    if (patch.billing_mode) {
      this.ent.billing_mode = patch.billing_mode
      if (patch.billing_mode === 'managed_cloud' && this.ent.credits.available_total === null) {
        this.ent.credits = {
          available_total: 1200,
          daily_refresh_balance: 200,
          monthly_fast_balance: 800,
          topup_balance: 200,
          settled_spend_usd: 12.5,
          off_peak_discount_pct: 50,
        }
      } else if (patch.billing_mode === 'self_hosted_byok') {
        this.ent.credits = {
          available_total: null,
          daily_refresh_balance: null,
          monthly_fast_balance: null,
          topup_balance: null,
          settled_spend_usd: null,
          off_peak_discount_pct: 50,
        }
      }
    }
    if (patch.tier) this.ent.tier = patch.tier
    if (typeof patch.topup_credits === 'number' && this.ent.credits.available_total !== null) {
      this.ent.credits.topup_balance = (this.ent.credits.topup_balance ?? 0) + patch.topup_credits
      this.ent.credits.available_total += patch.topup_credits
    }
    this.ent.revision += 1
    this.ent.updated_at = new Date().toISOString()
    return structuredClone(this.ent)
  }

  async verifyCommercePacks(input: VerifyCommercePacksInput): Promise<VerifyCommercePacksResult> {
    if (input.operation !== 'drama_crew_batch') {
      return { verified: true, pack_ids: structuredClone(this.ent.verified_pack_ids) }
    }
    if (!this.ent.quotas.pro_packs || this.ent.verified_pack_ids.length === 0) {
      return { verified: false, pack_ids: [], reason: '当前套餐没有已验证的剧组 packs。' }
    }
    return { verified: true, pack_ids: structuredClone(this.ent.verified_pack_ids) }
  }

  async quote(input: {
    operation: LaresQuoteOperation
    lane?: LaresExecutionLane
    quality?: 'low' | 'medium' | 'high' | 'auto'
    duration_s?: 5 | 10 | 15
    resolution?: '720p' | '1080p'
  }): Promise<CommerceQuotePayload> {
    const lane = input.lane ?? 'fast'
    const mult = input.resolution === '1080p' ? 2 : 1
    const durMult = input.duration_s === 15 ? 2.5 : input.duration_s === 10 ? 1.8 : 1
    const fast = Math.round(BASE_CREDITS[input.operation] * mult * durMult)
    const offPeak = Math.max(1, Math.floor(fast * 0.5))
    const effective = lane === 'off_peak' ? offPeak : fast
    const byok = this.ent.billing_mode === 'self_hosted_byok'
    const highCost = input.operation === 'image_compare_3' || input.operation.startsWith('video_') || input.operation === 'drama_crew_batch'
    return {
      schema: 'assistant.commerce_quote.v1',
      billing_mode: this.ent.billing_mode,
      tier: this.ent.tier,
      operation: input.operation,
      lane,
      fast_credits: fast,
      off_peak_credits: offPeak,
      effective_credits: byok ? 0 : effective,
      available_credits: this.ent.credits.available_total,
      tier_allowed: true,
      budget_guard_action: highCost ? 'require_confirm' : 'allow',
      deduction_plan: byok
        ? null
        : {
            from_daily_refresh: Math.min(effective, this.ent.credits.daily_refresh_balance ?? 0),
            from_monthly_fast: Math.max(0, effective - Math.min(effective, this.ent.credits.daily_refresh_balance ?? 0)),
            from_topup: 0,
          },
    }
  }
}
