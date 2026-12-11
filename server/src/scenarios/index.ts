import { assertExtensionEnabled, resolveExtensionFlagsFromEnv } from '../extensions/capability-gate.js';
import { randomUUID } from 'node:crypto';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { commerceHub, sha256Canonical } from '../commerce/index.js';
import type { LaresV4Record } from '../commerce/store.js';
import { mediaServiceFor } from '../media/index.js';
import { socialHub } from '../social/routes.js';

export type ScenarioId =
  | 'lares-scenario-manga-drama'
  | 'lares-scenario-screenplay'
  | 'lares-scenario-office-autopilot';

export interface ScenarioMatrixEntry {
  scenario_id: ScenarioId;
  readiness: 'exploratory' | 'first-support' | 'mature';
  playbook_id: 'manga-drama-crew' | 'script-writers-room' | 'executive-office-loop';
  recommended_pane: 'storyboard_cast' | 'script_outline_diff' | 'live_webapp_sandbox';
  target_user: string;
  job_to_be_done: string;
  paid_hypothesis: string;
  required_artifacts: string[];
  gate_checks: string[];
  review_evidence: string[];
  export_or_handoff: string[];
  validation_command: string;
  promotion_signal: string;
}

export const SCENARIO_MATRIX: readonly ScenarioMatrixEntry[] = [
  {
    scenario_id: 'lares-scenario-manga-drama',
    readiness: 'first-support',
    playbook_id: 'manga-drama-crew',
    recommended_pane: 'storyboard_cast',
    target_user: '独立漫剧创作者与 2-5 人短剧工作室',
    job_to_be_done: '从热榜灵感与分集剧本出发，先冻结角色三视图锚点，再生成静态分镜与逐镜图生视频/配音成片，避免第 4 镜人物漂移',
    paid_hypothesis: '高频消耗高清三候选生图与 720p/1080p 图生视频积分包，愿意为角色一致性门禁与闲时半价批量渲染付费',
    required_artifacts: ['episode_brief', 'character_anchor_refs', 'storyboard_shots'],
    gate_checks: ['lead_character_anchor_frozen', 'commerce_credit_preflight', 'continuity_verifier'],
    review_evidence: ['CharacterAnchorSheet', 'ShotCandidateStrip', 'MediaJobReceipt', 'VerifierReceipt'],
    export_or_handoff: ['Artifact(video/mp4)', 'scaena://shot-video/*', 'solocut_bundle:<project>:<episode>'],
    validation_command: 'cd agent/personal-assistant && bun test tests/scenarios-v4.test.ts',
    promotion_signal: '单集角色漂移返工率下降、单槽位局部重抽复用率 > 40%、视频积分复购',
  },
  {
    scenario_id: 'lares-scenario-screenplay',
    readiness: 'first-support',
    playbook_id: 'script-writers-room',
    recommended_pane: 'script_outline_diff',
    target_user: '网文改编编剧、短视频脚本策划与深度长文创作者',
    job_to_be_done: '通过大纲节拍拆解、Auctra 候选生成与爽点审稿，以块级 Hunk Diff 逐段采纳并将修改理由沉淀进个人口味规则',
    paid_hypothesis: '愿意为多评委对抗审稿、长上下文记忆库与专业编剧室模板包订阅 Plus/Pro',
    required_artifacts: ['beat_sheet', 'canvas_doc_ref'],
    gate_checks: ['human_hunk_review_before_canonical', 'citation_and_taste_preflight'],
    review_evidence: ['CanvasCollabHunks', 'TasteRuleCandidate', 'AuctraDraftProposal'],
    export_or_handoff: ['auctra_screenplay_revision', 'pinax_note_proposal'],
    validation_command: 'cd agent/personal-assistant && bun test tests/scenarios-v4.test.ts',
    promotion_signal: '块级 Hunk 一次采纳率 >= 65%、TasteRule 命中复用次数',
  },
  {
    scenario_id: 'lares-scenario-office-autopilot',
    readiness: 'first-support',
    playbook_id: 'executive-office-loop',
    recommended_pane: 'live_webapp_sandbox',
    target_user: '知识工作者、独立顾问与业务负责人',
    job_to_be_done: '常驻盯梢日程/待办/飞书邮件信号，主动起草简报或交互式数据看板，并在外发前自动拦截敏感财务与隐私字段',
    paid_hypothesis: '愿意为 24x7 云端事件盯梢并发数、托管动态看板站点配额与零配置模型网关续费',
    required_artifacts: ['proactive_draft_ref', 'grounded_context_pack'],
    gate_checks: ['daily_budget_guard', 'sensitive_egress_preflight', 'tier2_outbound_approval'],
    review_evidence: ['ProactiveDraftReceipt', 'EgressPreflightReport', 'SandboxAppBundleDigest'],
    export_or_handoff: ['HostedArtifactSite', 'Feishu/Pinax/DriveBridge Tier-2 Intent'],
    validation_command: 'cd agent/personal-assistant && bun test tests/scenarios-v4.test.ts',
    promotion_signal: '连续 7 天晨报/主动草稿打开率、零未经批准敏感外发',
  },
] as const;

export interface CharacterAnchorSlot {
  anchor_id: string;
  name: string;
  role: 'lead' | 'supporting' | 'location';
  reference_uri?: string;
  frozen: boolean;
  frozen_at?: string;
}

export type ShotSlotKind = 'still_frame' | 'video_clip' | 'voiceover' | 'dialogue';

export interface DramaShotSlot {
  shot_id: string;
  order: number;
  beat_title: string;
  dialogue: string;
  camera_note: string;
  character_anchor_ids: string[];
  still_artifact_ref?: string;
  video_artifact_ref?: string;
  audio_artifact_ref?: string;
  media_job_ref?: string;
  status: 'draft' | 'still_ready' | 'video_ready';
  revision: number;
  slot_revisions: Record<ShotSlotKind, number>;
}

export interface CrewSessionRecord extends LaresV4Record {
  schema: 'assistant.crew_session.v1';
  session_ref: string;
  scenario_id: ScenarioId;
  playbook_id: ScenarioMatrixEntry['playbook_id'];
  title: string;
  thread_kind?: 'bot' | 'team';
  thread_ref?: string;
  space_ref?: string;
  project_ref: string;
  episode_ref: string;
  status: 'active' | 'completed';
  character_anchors: CharacterAnchorSlot[];
  shots: DramaShotSlot[];
  beats: Array<{ beat_id: string; title: string; summary: string; status: 'planned' | 'drafted' | 'accepted' }>;
  solocut_bundle_ref?: string;
  created_at: string;
  updated_at: string;
}

export interface ProactiveDraftRecord extends LaresV4Record {
  schema: 'assistant.proactive_draft.v1';
  draft_ref: string;
  bot_ref: string;
  space_ref?: string;
  trigger_kind: 'commitment_due' | 'unsettled_observation' | 'milestone_upcoming';
  source_ref: string;
  title: string;
  proposed_message: string;
  suggested_action: string;
  status: 'pending' | 'accepted' | 'dismissed';
  created_at: string;
  updated_at: string;
}

export interface EgressFinding {
  category: 'financial' | 'privacy' | 'secret';
  label: string;
  recommendation: string;
}

export interface EgressPreflightResult {
  schema: 'assistant.egress_preflight.v1';
  verdict: 'clean' | 'sanitized_available' | 'blocked_secret';
  approval_tier: 1 | 2 | 3;
  findings: EgressFinding[];
  sanitized_text: string;
}

function rid(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
}

const SECRET_TOKEN_RE = /(?:sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|AKIA[0-9A-Z]{12,})/g;
const FINANCIAL_LINE_RE = /(?:(?:¥|\$|USD|RMB|CNY)\s?\d[\d,.]*|\d+(?:\.\d+)?\s*(?:万元|亿元|万美金)|(?:毛利|净利|底价|报价底牌|薪酬|工资|财报|营收|利润率|银行卡|对公账户|slide\s*6|第\s*6\s*页)[^\n。；]*)/gi;
const PRIVACY_LINE_RE = /(?:\b1[3-9]\d{9}\b|\b\d{17}[\dXx]\b|(?:体检|血压|病历|家庭住址|身份证号)[^\n。；]*)/g;

export function evaluateSensitiveEgress(text: string, targetChannel = 'external'): EgressPreflightResult {
  const findings: EgressFinding[] = [];
  let sanitized = text;

  if (SECRET_TOKEN_RE.test(text)) {
    SECRET_TOKEN_RE.lastIndex = 0;
    sanitized = sanitized.replace(SECRET_TOKEN_RE, '[REDACTED_SECRET]');
    findings.push({
      category: 'secret',
      label: '检测到疑似密钥或凭据令牌',
      recommendation: '严禁外发凭据；已自动剥离并阻断直接外发。',
    });
  }
  if (FINANCIAL_LINE_RE.test(text)) {
    FINANCIAL_LINE_RE.lastIndex = 0;
    sanitized = sanitized.replace(FINANCIAL_LINE_RE, '[已隐去敏感财务条目]');
    findings.push({
      category: 'financial',
      label: `检测到发往 ${targetChannel} 的财务/金额/底价敏感表述`,
      recommendation: '可使用剔除财务细节后的脱敏版本发送，或转入 Tier 2 人工审批确认原样发出。',
    });
  }
  if (PRIVACY_LINE_RE.test(text)) {
    PRIVACY_LINE_RE.lastIndex = 0;
    sanitized = sanitized.replace(PRIVACY_LINE_RE, '[已隐去个人隐私信息]');
    findings.push({
      category: 'privacy',
      label: '检测到手机号、身份号或个人健康/住址隐私信息',
      recommendation: '默认保护个人域隐私，建议采用脱敏文本或经本人 Tier 2 批准。',
    });
  }

  if (findings.some((f) => f.category === 'secret')) {
    return {
      schema: 'assistant.egress_preflight.v1',
      verdict: 'blocked_secret',
      approval_tier: 3,
      findings,
      sanitized_text: sanitized,
    };
  }
  if (findings.length > 0) {
    return {
      schema: 'assistant.egress_preflight.v1',
      verdict: 'sanitized_available',
      approval_tier: 2,
      findings,
      sanitized_text: sanitized,
    };
  }
  return {
    schema: 'assistant.egress_preflight.v1',
    verdict: 'clean',
    approval_tier: 1,
    findings: [],
    sanitized_text: text,
  };
}

export class ScenarioCrewService {
  now: () => string = () => new Date().toISOString();

  constructor(private readonly control: ControlPlane) {}

  private store() {
    return commerceHub(this.control).store;
  }

  listMatrix(): readonly ScenarioMatrixEntry[] {
    return SCENARIO_MATRIX;
  }

  createCrewSession(owner: string, raw: Record<string, unknown>): CrewSessionRecord {
    if (this.control.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked.');
    }
    const scenarioId: ScenarioId =
      raw.scenario_id === 'lares-scenario-screenplay' || raw.scenario_id === 'lares-scenario-office-autopilot'
        ? raw.scenario_id
        : 'lares-scenario-manga-drama';
    const entry = SCENARIO_MATRIX.find((s) => s.scenario_id === scenarioId)!;
    const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 120) : '未命名创作剧组会话';
    const sessionRef = rid('crew');
    const createdAt = this.now();

    const rawAnchors = Array.isArray(raw.character_anchors) ? raw.character_anchors : [];
    const anchors: CharacterAnchorSlot[] = rawAnchors.length > 0
      ? rawAnchors.map((a, idx) => {
          const o = a && typeof a === 'object' ? (a as Record<string, unknown>) : {};
          const role = o.role === 'supporting' || o.role === 'location' ? o.role : 'lead';
          const refUri = typeof o.reference_uri === 'string' && o.reference_uri.trim() ? o.reference_uri.trim() : undefined;
          return {
            anchor_id: typeof o.anchor_id === 'string' && o.anchor_id.trim() ? o.anchor_id.trim() : `anchor_${idx + 1}`,
            name: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : `主角 #${idx + 1}`,
            role,
            ...(refUri ? { reference_uri: refUri } : {}),
            frozen: o.frozen === true && Boolean(refUri),
            ...(o.frozen === true && refUri ? { frozen_at: createdAt } : {}),
          };
        })
      : [
          { anchor_id: 'anchor_lead_1', name: '主角设定卡', role: 'lead', frozen: false },
        ];

    const rawShots = Array.isArray(raw.shots) ? raw.shots : [];
    const shots: DramaShotSlot[] = rawShots.length > 0
      ? rawShots.map((s, idx) => {
          const o = s && typeof s === 'object' ? (s as Record<string, unknown>) : {};
          return {
            shot_id: typeof o.shot_id === 'string' && o.shot_id.trim() ? o.shot_id.trim() : `shot_${idx + 1}`,
            order: idx + 1,
            beat_title: typeof o.beat_title === 'string' && o.beat_title.trim() ? o.beat_title.trim() : `第 ${idx + 1} 镜`,
            dialogue: typeof o.dialogue === 'string' ? o.dialogue : '',
            camera_note: typeof o.camera_note === 'string' ? o.camera_note : '中景推近，竖屏 9:16',
            character_anchor_ids: Array.isArray(o.character_anchor_ids)
              ? o.character_anchor_ids.filter((x): x is string => typeof x === 'string')
              : anchors.filter((a) => a.role === 'lead').map((a) => a.anchor_id),
            status: 'draft',
            revision: 1,
            slot_revisions: { still_frame: 0, video_clip: 0, voiceover: 0, dialogue: 1 },
          };
        })
      : [
          {
            shot_id: 'shot_1',
            order: 1,
            beat_title: '开场悬念钩子',
            dialogue: '三秒之内，别回头。',
            camera_note: '特写逆光，竖屏 9:16',
            character_anchor_ids: anchors.map((a) => a.anchor_id),
            status: 'draft',
            revision: 1,
            slot_revisions: { still_frame: 0, video_clip: 0, voiceover: 0, dialogue: 1 },
          },
          {
            shot_id: 'shot_2',
            order: 2,
            beat_title: '冲突升级对峙',
            dialogue: '原来这份账本一直在你手里。',
            camera_note: '双人过肩切正反打，竖屏 9:16',
            character_anchor_ids: anchors.map((a) => a.anchor_id),
            status: 'draft',
            revision: 1,
            slot_revisions: { still_frame: 0, video_clip: 0, voiceover: 0, dialogue: 1 },
          },
        ];

    const rawBeats = Array.isArray(raw.beats) ? raw.beats : [];
    const beats: CrewSessionRecord['beats'] = rawBeats.length > 0
      ? rawBeats.map((b, idx) => {
          const o = b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
          const st = o.status === 'drafted' || o.status === 'accepted' ? o.status : 'planned';
          return {
            beat_id: typeof o.beat_id === 'string' && o.beat_id.trim() ? o.beat_id.trim() : `beat_${idx + 1}`,
            title: typeof o.title === 'string' && o.title.trim() ? o.title.trim() : `节拍 ${idx + 1}`,
            summary: typeof o.summary === 'string' ? o.summary : '',
            status: st,
          };
        })
      : shots.map((s) => ({ beat_id: `beat_${s.shot_id}`, title: s.beat_title, summary: s.dialogue, status: 'drafted' as const }));

    const projectRef = typeof raw.project_ref === 'string' && raw.project_ref.trim() ? raw.project_ref.trim() : `proj_${sessionRef.slice(5, 13)}`;
    const episodeRef = typeof raw.episode_ref === 'string' && raw.episode_ref.trim() ? raw.episode_ref.trim() : 'ep_01';

    const rec: CrewSessionRecord = {
      ref: sessionRef,
      owner_ref: owner,
      revision: 1,
      schema: 'assistant.crew_session.v1',
      session_ref: sessionRef,
      scenario_id: scenarioId,
      playbook_id: entry.playbook_id,
      title,
      ...(raw.thread_kind === 'bot' || raw.thread_kind === 'team' ? { thread_kind: raw.thread_kind } : {}),
      ...(typeof raw.thread_ref === 'string' && raw.thread_ref.trim() ? { thread_ref: raw.thread_ref.trim() } : {}),
      ...(typeof raw.space_ref === 'string' && raw.space_ref.trim() ? { space_ref: raw.space_ref.trim() } : {}),
      project_ref: projectRef,
      episode_ref: episodeRef,
      status: 'active',
      character_anchors: anchors,
      shots,
      beats,
      created_at: createdAt,
      updated_at: createdAt,
    };

    return this.store().put('crew_session', rec);
  }

  projectCrewSession(owner: string, rec: CrewSessionRecord): Record<string, unknown> {
    const locked = this.control.store.deviceLocked.get(owner) ?? false;
    const { owner_ref: _o, ref: _r, ...clean } = rec;
    if (!locked) return clean;
    return {
      schema: rec.schema,
      session_ref: rec.session_ref,
      scenario_id: rec.scenario_id,
      playbook_id: rec.playbook_id,
      title: '已保护（锁屏）',
      status: rec.status,
      character_anchors: rec.character_anchors.map((a) => ({ anchor_id: a.anchor_id, name: '已保护', role: a.role, frozen: a.frozen })),
      shots: rec.shots.map((s) => ({
        shot_id: s.shot_id,
        order: s.order,
        beat_title: '已保护（锁屏）',
        dialogue: '',
        camera_note: '',
        character_anchor_ids: s.character_anchor_ids,
        status: s.status,
        revision: s.revision,
        slot_revisions: s.slot_revisions,
      })),
      beats: [],
      redacted_preview: '已保护（锁屏）',
      created_at: rec.created_at,
      updated_at: rec.updated_at,
    };
  }

  getCrewSession(owner: string, sessionRef: string): CrewSessionRecord {
    const rec = this.store().get<CrewSessionRecord>('crew_session', sessionRef, owner);
    if (!rec) throw new ControlPlaneApiError(404, 'not_found', `Crew session ${sessionRef} not found.`);
    return rec;
  }

  listCrewSessions(owner: string, threadKind?: string, threadRef?: string): CrewSessionRecord[] {
    return this.store()
      .list<CrewSessionRecord>('crew_session', owner, (s) => {
        if (threadKind && s.thread_kind !== threadKind) return false;
        if (threadRef && s.thread_ref !== threadRef) return false;
        return true;
      })
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  freezeAnchor(owner: string, sessionRef: string, anchorId: string, referenceUri: string): CrewSessionRecord {
    if (this.control.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked.');
    }
    const session = this.getCrewSession(owner, sessionRef);
    const anchor = session.character_anchors.find((a) => a.anchor_id === anchorId);
    if (!anchor) throw new ControlPlaneApiError(404, 'not_found', `Anchor ${anchorId} not found.`);
    if (!referenceUri || (!referenceUri.startsWith('eikona://artifact/') && !referenceUri.startsWith('art_'))) {
      throw new ControlPlaneApiError(400, 'invalid_reference_uri', 'Anchor freeze requires an eikona://artifact/<id> or art_<id> URI.');
    }
    anchor.reference_uri = referenceUri;
    anchor.frozen = true;
    anchor.frozen_at = this.now();
    session.revision += 1;
    session.updated_at = this.now();
    return this.store().put('crew_session', session);
  }

  async renderEpisodeBatch(
    owner: string,
    sessionRef: string,
    opts: { lane?: 'fast' | 'off_peak'; confirmed?: boolean; idempotency_key?: string } = {},
  ): Promise<CrewSessionRecord> {
    if (this.control.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked.');
    }
    if (opts.idempotency_key) {
      const scope = `${owner}:crew_batch:${sessionRef}:${opts.idempotency_key}`;
      const prior = this.store().checkIdempotency<CrewSessionRecord>(scope, JSON.stringify({ lane: opts.lane ?? 'fast', confirmed: opts.confirmed === true }));
      if (prior.hit) {
        if (prior.conflict) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Conflicting render-batch payload for Idempotency-Key.');
        return prior.result!;
      }
    }
    const session = this.getCrewSession(owner, sessionRef);
    const unfrozenLeads = session.character_anchors.filter((a) => a.role === 'lead' && (!a.frozen || !a.reference_uri));
    if (unfrozenLeads.length > 0) {
      throw new ControlPlaneApiError(
        409,
        'character_anchor_unfrozen',
        `Cannot batch-render episode video before freezing lead character anchors: ${unfrozenLeads.map((a) => a.name).join(', ')}.`,
        false,
        'freeze_character_anchors_first',
      );
    }

    const anchorUris = session.character_anchors
      .map((a) => a.reference_uri)
      .filter((u): u is string => Boolean(u));
    assertExtensionEnabled('vertical_media');
    const media = mediaServiceFor(this.control);

    for (const shot of session.shots) {
      if (!shot.still_artifact_ref) {
        const stillArt = this.control.artifacts.createArtifact(owner, {
          kind: 'image',
          title: `分镜静帧 · ${shot.beat_title}`,
          mime: 'image/png',
          size_bytes: 96_000,
          sensitivity: 'private',
          preview: { width: 1152, height: 2048 },
          content: { text: JSON.stringify({ session_ref: session.session_ref, shot_id: shot.shot_id, kind: 'still' }) },
        });
        shot.still_artifact_ref = stillArt.artifact_ref;
        shot.slot_revisions.still_frame += 1;
      }

      if (!shot.audio_artifact_ref) {
        const audioArt = this.control.artifacts.createArtifact(owner, {
          kind: 'audio',
          title: `Sonora 配音 · ${shot.beat_title}`,
          mime: 'audio/mpeg',
          size_bytes: 48_000,
          sensitivity: 'private',
          preview: { duration_ms: 5000, peaks: [0.3, 0.7, 0.5, 0.8] },
          content: { text: JSON.stringify({ session_ref: session.session_ref, shot_id: shot.shot_id, dialogue: shot.dialogue }) },
        });
        shot.audio_artifact_ref = audioArt.artifact_ref;
        shot.slot_revisions.voiceover += 1;
      }

      if (shot.status === 'video_ready' && shot.video_artifact_ref) {
        continue;
      }
      const sub = await media.submitJob(owner, `crew_${session.session_ref}_${shot.shot_id}_v${shot.slot_revisions.video_clip + 1}`, {
        kind: 'video_i2v',
        route: 'scaena_shot',
        lane: opts.lane ?? 'fast',
        confirmed: opts.confirmed === true,
        prompt: `${shot.beat_title} · ${shot.camera_note} · ${shot.dialogue}`,
        reference_uris: anchorUris,
        scaena_binding: {
          project_ref: session.project_ref,
          episode_ref: session.episode_ref,
          shot_ref: shot.shot_id,
          character_anchor_refs: anchorUris,
          sonora_audio_ref: `sonora://voice/${shot.shot_id}`,
        },
      });
      const jobView = sub.job as { job_ref: string; artifact_refs: string[]; scaena_binding?: { solocut_bundle_ref: string } };
      shot.media_job_ref = jobView.job_ref;
      shot.video_artifact_ref = jobView.artifact_refs[0];
      shot.status = 'video_ready';
      shot.slot_revisions.video_clip += 1;
      shot.revision += 1;
      if (jobView.scaena_binding?.solocut_bundle_ref) {
        session.solocut_bundle_ref = jobView.scaena_binding.solocut_bundle_ref;
      }
    }

    session.revision += 1;
    session.updated_at = this.now();
    const saved = this.store().put('crew_session', session);
    if (opts.idempotency_key) {
      const scope = `${owner}:crew_batch:${sessionRef}:${opts.idempotency_key}`;
      this.store().saveIdempotency(scope, JSON.stringify({ lane: opts.lane ?? 'fast', confirmed: opts.confirmed === true }), saved);
    }
    await this.store().settle();
    return saved;
  }

  /**
   * Manus 2.0 / Seko style slot-level partial reroll: updates ONLY the targeted slot on one shot,
   * leaving all sibling shots and untouched slots on the same shot intact.
   */
  async rerollShotSlot(
    owner: string,
    sessionRef: string,
    shotId: string,
    input: { slot: ShotSlotKind; prompt_override?: string; dialogue_override?: string; confirmed?: boolean },
  ): Promise<{ rerolled_shot: DramaShotSlot; session: CrewSessionRecord }> {
    const session = this.getCrewSession(owner, sessionRef);
    const shot = session.shots.find((s) => s.shot_id === shotId);
    if (!shot) throw new ControlPlaneApiError(404, 'not_found', `Shot ${shotId} not found in crew session ${sessionRef}.`);

    const slot = input.slot;
    if (slot !== 'still_frame' && slot !== 'video_clip' && slot !== 'voiceover' && slot !== 'dialogue') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'slot must be still_frame, video_clip, voiceover, or dialogue.');
    }

    if (slot === 'dialogue') {
      const nextText = (input.dialogue_override ?? input.prompt_override ?? '').trim();
      if (!nextText) throw new ControlPlaneApiError(400, 'invalid_argument', 'dialogue_override is required for dialogue slot reroll.');
      shot.dialogue = nextText;
      shot.slot_revisions.dialogue += 1;
    } else if (slot === 'still_frame') {
      const art = this.control.artifacts.createArtifact(owner, {
        kind: 'image',
        title: `分镜重抽静帧 v${shot.slot_revisions.still_frame + 1} · ${shot.beat_title}`,
        mime: 'image/png',
        size_bytes: 98_000,
        sensitivity: 'private',
        preview: { width: 1152, height: 2048 },
        content: { text: JSON.stringify({ shot_id: shot.shot_id, reroll: shot.slot_revisions.still_frame + 1, note: input.prompt_override ?? '' }) },
      });
      shot.still_artifact_ref = art.artifact_ref;
      shot.slot_revisions.still_frame += 1;
    } else if (slot === 'voiceover') {
      const art = this.control.artifacts.createArtifact(owner, {
        kind: 'audio',
        title: `Sonora 重录配音 v${shot.slot_revisions.voiceover + 1} · ${shot.beat_title}`,
        mime: 'audio/mpeg',
        size_bytes: 49_000,
        sensitivity: 'private',
        preview: { duration_ms: 5000, peaks: [0.4, 0.85, 0.6, 0.75] },
        content: { text: JSON.stringify({ shot_id: shot.shot_id, reroll: shot.slot_revisions.voiceover + 1, dialogue: shot.dialogue }) },
      });
      shot.audio_artifact_ref = art.artifact_ref;
      shot.slot_revisions.voiceover += 1;
    } else {
      const unfrozenLeads = session.character_anchors.filter((a) => a.role === 'lead' && (!a.frozen || !a.reference_uri));
      if (unfrozenLeads.length > 0) {
        throw new ControlPlaneApiError(409, 'character_anchor_unfrozen', 'Lead character anchors must be frozen before rerolling video_clip.');
      }
      const anchorUris = session.character_anchors.map((a) => a.reference_uri).filter((u): u is string => Boolean(u));
      const nextRev = shot.slot_revisions.video_clip + 1;
      assertExtensionEnabled('vertical_media');
      const sub = await mediaServiceFor(this.control).submitJob(
        owner,
        `reroll_${session.session_ref}_${shot.shot_id}_video_v${nextRev}`,
        {
          kind: 'video_i2v',
          route: 'scaena_shot',
          confirmed: input.confirmed === true,
          prompt: input.prompt_override?.trim() || `${shot.beat_title} · 局部重抽 v${nextRev}`,
          reference_uris: anchorUris,
          scaena_binding: {
            project_ref: session.project_ref,
            episode_ref: session.episode_ref,
            shot_ref: shot.shot_id,
            character_anchor_refs: anchorUris,
          },
        },
      );
      const jobView = sub.job as { job_ref: string; artifact_refs: string[] };
      shot.media_job_ref = jobView.job_ref;
      shot.video_artifact_ref = jobView.artifact_refs[0];
      shot.status = 'video_ready';
      shot.slot_revisions.video_clip = nextRev;
    }

    shot.revision += 1;
    session.revision += 1;
    session.updated_at = this.now();
    const saved = this.store().put('crew_session', session);
    await this.store().settle();
    const updatedShot = saved.shots.find((s) => s.shot_id === shotId)!;
    return { rerolled_shot: updatedShot, session: saved };
  }

  /**
   * Grok Bot 1.0 style Proactive Initiative Scanner (strictly gated by space daily budget).
   */
  scanProactiveInitiatives(owner: string, input: { space_ref?: string; bot_ref?: string } = {}): {
    status: 'scanned' | 'budget_exhausted' | 'disabled';
    remaining_space_units: number | null;
    created_drafts: ProactiveDraftRecord[];
  } {
    if (!resolveExtensionFlagsFromEnv().vertical_scenarios) return { status: 'disabled', remaining_space_units: null, created_drafts: [] };
    if (this.control.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked.');
    }
    const shub = socialHub(this.control);
    const targetSpace = input.space_ref ? shub.svc.space(owner, input.space_ref) : shub.svc.listSpaces(owner)[0];
    let remainingUnits: number | null = null;
    if (targetSpace) {
      remainingUnits = targetSpace.token_budget_pool.total_units - targetSpace.token_budget_pool.spent_units;
      if (remainingUnits <= 0) {
        return { status: 'budget_exhausted', remaining_space_units: remainingUnits, created_drafts: [] };
      }
    }
    const ent = commerceHub(this.control).commerce.getEntitlement(owner);
    if (ent.billing_mode === 'managed_cloud' && ent.credits.available_total !== null && ent.credits.available_total <= 0) {
      return { status: 'budget_exhausted', remaining_space_units: remainingUnits, created_drafts: [] };
    }
    const pendingCount = this.store().list<ProactiveDraftRecord>('proactive_draft', owner, (d) => d.status === 'pending').length;
    if (pendingCount >= 10) {
      return { status: 'scanned', remaining_space_units: remainingUnits, created_drafts: [] };
    }

    const botRef = input.bot_ref
      ?? [...this.control.store.bots.values()].find((b) => b.owner_ref === owner)?.bot_ref
      ?? 'bot_chief_of_staff';

    const existingSourceRefs = new Set(
      this.store()
        .list<ProactiveDraftRecord>('proactive_draft', owner)
        .map((d) => d.source_ref),
    );

    const created: ProactiveDraftRecord[] = [];
    const nowIso = this.now();

    for (const c of this.control.store.commitments.values()) {
      const actionable = c.status === 'open' || c.status === 'active' || c.status === 'due' || c.status === 'at_risk';
      if (c.owner_ref !== owner || !actionable || existingSourceRefs.has(c.ref)) continue;
      const draft: ProactiveDraftRecord = {
        ref: rid('pdraft'),
        owner_ref: owner,
        revision: 1,
        schema: 'assistant.proactive_draft.v1',
        draft_ref: '',
        bot_ref: botRef,
        ...(input.space_ref ? { space_ref: input.space_ref } : {}),
        trigger_kind: 'commitment_due',
        source_ref: c.ref,
        title: `主动跟进：${c.title}`,
        proposed_message: `我注意到承诺事项「${c.title}」即将到期，已为你准备好跟进提纲与状态核对草稿，确认后即可派发执行。`,
        suggested_action: 'dispatch_followup_run',
        status: 'pending',
        created_at: nowIso,
        updated_at: nowIso,
      };
      draft.draft_ref = draft.ref;
      created.push(this.store().put('proactive_draft', draft));
      if (created.length >= 3) break;
    }

    if (created.length === 0) {
      for (const obs of this.control.store.observations.values()) {
        if (obs.owner_ref !== owner || existingSourceRefs.has(obs.ref)) continue;
        const draft: ProactiveDraftRecord = {
          ref: rid('pdraft'),
          owner_ref: owner,
          revision: 1,
          schema: 'assistant.proactive_draft.v1',
          draft_ref: '',
          bot_ref: botRef,
          ...(input.space_ref ? { space_ref: input.space_ref } : {}),
          trigger_kind: 'unsettled_observation',
          source_ref: obs.ref,
          title: `主动简报：${obs.summary.slice(0, 36)}`,
          proposed_message: `针对最新观察信号「${obs.summary.slice(0, 60)}」，我整理了一份三步行动预案，需要我接手推进吗？`,
          suggested_action: 'convert_to_todo',
          status: 'pending',
          created_at: nowIso,
          updated_at: nowIso,
        };
        draft.draft_ref = draft.ref;
        created.push(this.store().put('proactive_draft', draft));
        if (created.length >= 2) break;
      }
    }

    return { status: 'scanned', remaining_space_units: remainingUnits, created_drafts: created };
  }

  listProactiveDrafts(owner: string): ProactiveDraftRecord[] {
    const locked = this.control.store.deviceLocked.get(owner) ?? false;
    return this.store()
      .list<ProactiveDraftRecord>('proactive_draft', owner)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((d) =>
        locked
          ? { ...d, title: '已保护（锁屏）', proposed_message: '已保护（锁屏）' }
          : d,
      );
  }

  decideProactiveDraft(owner: string, draftRef: string, decision: 'accept' | 'dismiss'): ProactiveDraftRecord {
    if (this.control.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked.');
    }
    const draft = this.store().get<ProactiveDraftRecord>('proactive_draft', draftRef, owner);
    if (!draft) throw new ControlPlaneApiError(404, 'not_found', `Proactive draft ${draftRef} not found.`);
    draft.status = decision === 'accept' ? 'accepted' : 'dismissed';
    draft.revision += 1;
    draft.updated_at = this.now();
    return this.store().put('proactive_draft', draft);
  }

  /**
   * Grok Build / Grok Bot 1.0 `/skillify`: turns a successful Run, CrewSession, or human lesson
   * into a declarative Skill + optional PromptApp + TasteRule candidate (zero executable scripts).
   */
  skillify(
    owner: string,
    idempotencyKey: string | undefined,
    raw: {
      source_kind: 'run' | 'crew_session' | 'lesson';
      source_ref: string;
      name?: string;
      lesson_rule?: string;
      create_prompt_app?: boolean;
    },
  ): Record<string, unknown> {
    if (this.control.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked.');
    }
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'skillify requires an Idempotency-Key.');
    }
    const cstore = this.store();
    const scope = `${owner}:skillify:${idempotencyKey}`;
    const digest = JSON.stringify(raw);
    const prior = cstore.checkIdempotency<Record<string, unknown>>(scope, digest);
    if (prior.hit) {
      if (prior.conflict) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Conflicting skillify payload for Idempotency-Key.');
      return { ...prior.result!, replayed: true };
    }

    let derivedTitle = raw.name?.trim() || '';
    let steps: string[] = [];

    if (raw.source_kind === 'run') {
      const run = this.control.store.runs.get(raw.source_ref);
      if (!run || run.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', `Run ${raw.source_ref} not found.`);
      const summaryText = run.summary ?? '已完成运行';
      derivedTitle ||= `SOP · ${summaryText.slice(0, 28)}`;
      const runSteps = this.control.artifacts.steps(run.ref);
      steps = runSteps.length > 0 ? runSteps.map((s) => s.title) : [summaryText, '核对产物与验收标准'];
    } else if (raw.source_kind === 'crew_session') {
      const cs = this.getCrewSession(owner, raw.source_ref);
      derivedTitle ||= `剧组配方 · ${cs.title.slice(0, 24)}`;
      steps = [
        `场景模板：${cs.scenario_id} (${cs.playbook_id})`,
        `冻结主角锚点（共 ${cs.character_anchors.length} 项）`,
        ...cs.shots.map((s) => `镜头 ${s.order}：${s.beat_title}（${s.camera_note}）`),
      ];
    } else {
      derivedTitle ||= '经验技能草稿';
      steps = [raw.lesson_rule?.trim() || '先对齐目标价值，再列关键证据与交付项'];
    }

    const skillMarkdown = [
      `# ${derivedTitle}`,
      '',
      '## Declarative Steps',
      ...steps.map((s, idx) => `${idx + 1}. ${s}`),
    ].join('\n');

    const skillManifest = {
      schema: 'assistant.skillified_sop.v1',
      source_kind: raw.source_kind,
      source_ref: raw.source_ref,
      title: derivedTitle,
      steps,
      executable_code: false,
    };
    const manifestDigest = sha256Canonical(skillManifest);

    let promptAppRef: string | undefined;
    if (raw.create_prompt_app) {
      const createdApp = this.control.office.promptApps.createPromptApp(
        owner,
        {
          name: derivedTitle.slice(0, 40),
          category: '技能提炼',
          description: `从 ${raw.source_kind}:${raw.source_ref} 提炼的可复用工作流`,
          template: `${skillMarkdown}\n\n本次任务补充说明：\n{{brief}}`,
          fields: [{ name: 'brief', label: '任务补充说明', kind: 'textarea', required: true }],
          tool_mode: 'none',
          reasoning_level: 'medium',
          incognito: false,
          pinned: false,
        },
        `skillify_app_${idempotencyKey}`,
      );
      promptAppRef = createdApp.app.app_ref;
    }

    let tasteRuleRef: string | undefined;
    if (raw.lesson_rule && raw.lesson_rule.trim()) {
      const rule = socialHub(this.control).taste.propose(owner, {
        text: raw.lesson_rule.trim(),
        source: 'correction',
      });
      tasteRuleRef = rule.rule_id;
    }

    const result = {
      schema: 'assistant.skillify_result.v1',
      replayed: false,
      title: derivedTitle,
      skill_markdown: skillMarkdown,
      steps,
      manifest_digest: manifestDigest,
      executable_code: false,
      ...(promptAppRef ? { prompt_app_ref: promptAppRef } : {}),
      ...(tasteRuleRef ? { taste_rule_ref: tasteRuleRef } : {}),
    };
    cstore.saveIdempotency(scope, digest, result);
    return result;
  }
}

const scenarioServices = new WeakMap<ControlPlane, ScenarioCrewService>();

export function scenarioServiceFor(control: ControlPlane): ScenarioCrewService {
  let s = scenarioServices.get(control);
  if (!s) {
    s = new ScenarioCrewService(control);
    scenarioServices.set(control, s);
  }
  return s;
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, x-user-ref, idempotency-key, if-match, if-none-match',
};
const jsonCors = (data: unknown, status = 200) => Response.json(data, { status, headers: CORS });

export async function dispatchScenarioCrewRoutes(
  request: Request,
  url: URL,
  owner: string,
  control: ControlPlane,
): Promise<Response | null | undefined> {
  const p = url.pathname;
  const matchesPrefix =
    p.startsWith('/v1/scenarios/') ||
    p.startsWith('/v1/crews/') ||
    p.startsWith('/v1/proactive/') ||
    p === '/v1/office/egress-preflight' ||
    p === '/v1/playbooks/skillify';
  if (!matchesPrefix) return undefined;
  if (!resolveExtensionFlagsFromEnv().vertical_scenarios) return null;

  const method = request.method.toUpperCase();
  if (method !== 'GET' && control.store.killSwitches.writer) {
    throw new ControlPlaneApiError(503, 'writer_unavailable', 'Writer kill-switch is active.');
  }
  const idem = request.headers.get('idempotency-key') ?? undefined;
  const svc = scenarioServiceFor(control);
  const body = async (): Promise<Record<string, unknown>> => {
    const v = await request.json().catch(() => ({}));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  };

  if (p === '/v1/scenarios/matrix' && method === 'GET') {
    return jsonCors({ schema: 'assistant.scenario_matrix.v1', scenarios: svc.listMatrix() });
  }
  if (p === '/v1/crews/sessions' && method === 'GET') {
    return jsonCors({
      schema: 'assistant.crew_session_list.v1',
      sessions: svc
        .listCrewSessions(
          owner,
          url.searchParams.get('thread_kind') ?? undefined,
          url.searchParams.get('thread_ref') ?? undefined,
        )
        .map((s) => svc.projectCrewSession(owner, s)),
    });
  }
  if (p === '/v1/crews/sessions' && method === 'POST') {
    const created = svc.createCrewSession(owner, await body());
    await commerceHub(control).store.settle();
    return jsonCors({ session: svc.projectCrewSession(owner, created) }, 201);
  }

  const getCrew = p.match(/^\/v1\/crews\/sessions\/([^/]+)$/);
  if (getCrew && method === 'GET') {
    return jsonCors({ session: svc.projectCrewSession(owner, svc.getCrewSession(owner, decodeURIComponent(getCrew[1]!))) });
  }

  const freezeMatch = p.match(/^\/v1\/crews\/sessions\/([^/]+)\/anchors\/([^/]+)\/freeze$/);
  if (freezeMatch && method === 'POST') {
    const b = await body();
    const updated = svc.freezeAnchor(
      owner,
      decodeURIComponent(freezeMatch[1]!),
      decodeURIComponent(freezeMatch[2]!),
      typeof b.reference_uri === 'string' ? b.reference_uri : '',
    );
    await commerceHub(control).store.settle();
    return jsonCors({ session: updated });
  }

  const batchMatch = p.match(/^\/v1\/crews\/sessions\/([^/]+)\/render-batch$/);
  if (batchMatch && method === 'POST') {
    const b = await body();
    const updated = await svc.renderEpisodeBatch(owner, decodeURIComponent(batchMatch[1]!), {
      ...(b.lane === 'off_peak' || b.lane === 'fast' ? { lane: b.lane } : {}),
      ...(typeof b.confirmed === 'boolean' ? { confirmed: b.confirmed } : {}),
      ...(idem ? { idempotency_key: idem } : {}),
    });
    return jsonCors({ session: svc.projectCrewSession(owner, updated) });
  }

  const rerollMatch = p.match(/^\/v1\/crews\/sessions\/([^/]+)\/shots\/([^/]+)\/reroll$/);
  if (rerollMatch && method === 'POST') {
    const b = await body();
    const out = await svc.rerollShotSlot(
      owner,
      decodeURIComponent(rerollMatch[1]!),
      decodeURIComponent(rerollMatch[2]!),
      {
        slot: (typeof b.slot === 'string' ? b.slot : '') as ShotSlotKind,
        ...(typeof b.prompt_override === 'string' ? { prompt_override: b.prompt_override } : {}),
        ...(typeof b.dialogue_override === 'string' ? { dialogue_override: b.dialogue_override } : {}),
        ...(typeof b.confirmed === 'boolean' ? { confirmed: b.confirmed } : {}),
      },
    );
    return jsonCors(out);
  }

  if (p === '/v1/proactive/scan' && method === 'POST') {
    const b = await body();
    const out = svc.scanProactiveInitiatives(owner, {
      ...(typeof b.space_ref === 'string' ? { space_ref: b.space_ref } : {}),
      ...(typeof b.bot_ref === 'string' ? { bot_ref: b.bot_ref } : {}),
    });
    await commerceHub(control).store.settle();
    return jsonCors(out);
  }
  if (p === '/v1/proactive/drafts' && method === 'GET') {
    return jsonCors({ schema: 'assistant.proactive_draft_list.v1', drafts: svc.listProactiveDrafts(owner) });
  }
  const decideDraft = p.match(/^\/v1\/proactive\/drafts\/([^/]+)\/decide$/);
  if (decideDraft && method === 'POST') {
    const b = await body();
    const dec = b.decision === 'accept' ? 'accept' : 'dismiss';
    const updated = svc.decideProactiveDraft(owner, decodeURIComponent(decideDraft[1]!), dec);
    await commerceHub(control).store.settle();
    return jsonCors({ draft: updated });
  }

  if (p === '/v1/office/egress-preflight' && method === 'POST') {
    const b = await body();
    const text = typeof b.text === 'string' ? b.text : '';
    const channel = typeof b.target_channel === 'string' ? b.target_channel : 'external';
    return jsonCors(evaluateSensitiveEgress(text, channel));
  }

  if (p === '/v1/playbooks/skillify' && method === 'POST') {
    const b = await body();
    const sourceKind = b.source_kind === 'crew_session' || b.source_kind === 'lesson' ? b.source_kind : 'run';
    const out = svc.skillify(owner, idem ?? (typeof b.idempotency_key === 'string' ? b.idempotency_key : undefined), {
      source_kind: sourceKind,
      source_ref: typeof b.source_ref === 'string' ? b.source_ref : 'manual',
      ...(typeof b.name === 'string' ? { name: b.name } : {}),
      ...(typeof b.lesson_rule === 'string' ? { lesson_rule: b.lesson_rule } : {}),
      ...(typeof b.create_prompt_app === 'boolean' ? { create_prompt_app: b.create_prompt_app } : {}),
    });
    return jsonCors(out, out.replayed ? 200 : 201);
  }

  return undefined;
}
