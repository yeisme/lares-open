import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import {
  type DecisionResultItem,
  GEMINI_DECISION_MODEL,
  VIDEO_CUT_PLAN_SCHEMA,
  type VideoCutAnalyzeRequest,
  type VideoCutDecisionItem,
  type VideoCutExecuteRequest,
  type VideoCutExecutionReceipt,
  type VideoCutPlan,
  type VideoCutPlanSummary,
  type VideoCutRulingRequest,
  type VideoSegmentCandidate,
  VideoSpeedHintSchema,
  VideoTransitionKindSchema,
} from '../../../../packages/contracts/src/gemini-decisions.js';
import type { ControlPlane } from '../../core.js';
import { ControlPlaneApiError } from '../../errors.js';
import {
  type DecisionClientOptions,
  resolveGoogleDecisionConfig,
  uploadFileForDecision,
} from '../../decisions/client.js';
import { assertDecisionWrite, runDecisionPasses } from '../../decisions/routes.js';
import { buildSegmentDecisionQuestions, rubricFor } from './presets.js';
import { type CommandRunner, makeProxy, segmentVideo } from './segmenter.js';
import { connectedEditroom, type Editroom } from './editroom.js';
import { executeEditroom, reconcileEditroom } from './executors/editroom-executor.js';
import { generateCmx3600Edl, generateFcpxml11, keptClips, renderRoughCutMp4 } from './executors/headless-executor.js';
import { budgetsFor } from '../../routines/budgets.js';
import { BLOB_DIR, MAX_ARTIFACT_BYTES } from '../../artifacts.js';

function assignZone(s: VideoCutDecisionItem, threshold: number) {
  if (s.human_override) {
    s.zone = s.human_override === 'cut' ? 'auto_cut' : 'auto_keep';
    s.effective_action = s.human_override;
  } else {
    s.zone = s.confidence < threshold || s.flags.conflict_detected
      ? 'needs_you'
      : s.keep_prob < 0.65 || s.flags.is_dead_air || s.flags.is_technical_reject
      ? 'auto_cut'
      : 'auto_keep';
    s.effective_action = s.zone === 'auto_cut'
      ? 'cut'
      : s.shot_role === 'cold_open_hook'
      ? 'hook'
      : s.shot_role === 'b_roll'
      ? 'broll'
      : 'keep';
  }
}

function compile(
  s: VideoSegmentCandidate,
  results: Record<string, DecisionResultItem>,
  threshold: number,
  zoom: boolean,
): VideoCutDecisionItem {
  const bool = (...keys: string[]) => keys.some((k) => results[k]?.type === 'noul' && results[k].noul >= 0.5);
  const choice = (...keys: string[]) => keys.map((k) => results[k]).find((x) => x?.type === 'choice')?.choice;
  const score = (...keys: string[]) => {
    const v = keys.map((k) => results[k]).find((x) => x?.type === 'score')?.score;
    return v === undefined ? undefined : Math.min(5, Math.max(0, v));
  };
  const keep = results.keep;
  if (keep?.type !== 'noul') {
    throw new ControlPlaneApiError(504, 'decision_outcome_unknown', 'No usable keep decision was returned.');
  }
  const role = choice('shot_role', 'story_beat', 'segment_role') ?? 'segment';
  const hookPower = score('hook_power', 'visual_impact', 'retention_energy');
  const hook = bool('is_hook_candidate', 'is_first_3s_hook') || role === 'cold_open_hook' || role === 'hook';
  const technical = bool('is_technical_reject', 'is_visual_artifact', 'is_unsteady_or_blurry');
  const dead = bool('is_dead_air', 'is_dead_air_or_filler', 'is_redundant_take') ||
    ['discard', 'retake_discard', 'filler_cut'].includes(role);
  const conflict = technical && (hook || (hookPower ?? 0) >= 4);
  const confidence = Math.min(...Object.values(results).map((r) => r.confidence));
  const item: VideoCutDecisionItem = {
    ...s,
    keep_prob: keep.noul,
    confidence,
    shot_role: role,
    order_index: s.index,
    zone: 'needs_you',
    effective_action: 'keep',
    reason: conflict
      ? 'Strong hook conflicts with a technical rejection.'
      : technical
      ? 'Technical rejection.'
      : dead
      ? 'Dead air or repeated material.'
      : 'Rubric keep probability ' + keep.noul.toFixed(2) + '.',
    scores: {
      hook_power: hookPower,
      visual_craft: score('composition_craft', 'visual_impact'),
      pacing_energy: score('pacing_momentum', 'retention_energy'),
      narrative_value: score('emotional_resonance', 'delivery_clarity'),
    },
    flags: {
      is_dead_air: dead,
      is_technical_reject: technical,
      is_hook_candidate: hook,
      conflict_detected: conflict,
    },
    edit_hints: {
      transition: VideoTransitionKindSchema.safeParse(choice('recommended_transition')).data ?? 'none',
      speed_hint: VideoSpeedHintSchema.safeParse(choice('recommended_speed')).data ?? 'normal_1x',
      caption_emphasis: bool('needs_caption_emphasis'),
    },
    raw_results: results,
    zoom_rescored: zoom,
  };
  assignZone(item, threshold);
  return item;
}

export function summarize(segments: VideoCutDecisionItem[], tokens: number, cost: number): VideoCutPlanSummary {
  const source = segments.reduce((d, s) => d + s.duration_s, 0);
  const kept = segments.filter((s) => s.zone === 'auto_keep').reduce((d, s) => d + s.duration_s, 0);
  return {
    total_segments: segments.length,
    auto_keep_count: segments.filter((s) => s.zone === 'auto_keep').length,
    needs_you_count: segments.filter((s) => s.zone === 'needs_you').length,
    auto_cut_count: segments.filter((s) => s.zone === 'auto_cut').length,
    zoom_rescored_count: segments.filter((s) => s.zoom_rescored).length,
    source_duration_s: source,
    kept_duration_s: kept,
    reduction_pct: source ? 100 * (1 - kept / source) : 0,
    estimated_input_tokens: tokens,
    estimated_output_tokens: 0,
    estimated_cost_usd: cost,
  };
}
type AnalyzeOptions = DecisionClientOptions & { run?: CommandRunner; editroom?: Editroom };
export async function analyzeVideo(
  control: ControlPlane,
  owner: string,
  input: VideoCutAnalyzeRequest,
  opts: AnalyzeOptions = {},
) {
  assertDecisionWrite(control, owner);
  budgetsFor(control).assertAllowed(owner, input);
  rubricFor(input.preset_id, input.custom_rubric);
  const cfg = resolveGoogleDecisionConfig(owner);
  if (!cfg.ready) {
    throw new ControlPlaneApiError(503, 'decision_unconfigured', 'Configure the Google provider first.');
  }
  const stage = await segmentVideo(control, owner, input.source, {
    run: opts.run,
    editroom: opts.editroom,
    proxy_fps: input.proxy_fps,
  });
  let tokens = 0, cost = 0;
  const threshold = input.confidence_threshold ?? 0.85;
  const items: VideoCutDecisionItem[] = [];
  async function evaluateClip(path: string, candidates: VideoSegmentCandidate[], zoom: boolean) {
    const anchored = zoom ? candidates.map((s) => ({ ...s, start_s: 0, end_s: s.duration_s })) : candidates;
    const batches = buildSegmentDecisionQuestions(anchored, input.preset_id, input.custom_rubric);
    const responses = await runDecisionPasses(
      control,
      owner,
      cfg,
      { bot_ref: input.bot_ref, team_ref: input.team_ref },
      batches,
      async () => {
        const file = await uploadFileForDecision(cfg, { file: path, mime_type: 'video/mp4' }, opts);
        return {
          input: [{
            type: 'file_uri',
            mime_type: file.mime_type,
            file_uri: file.file_uri,
            video_metadata: { fps: zoom ? 4 : input.proxy_fps ?? 1.5 },
          }],
          cleanup: file.cleanup,
        };
      },
      opts,
    );
    const results = Object.create(null) as Record<string, DecisionResultItem>;
    for (const response of responses) {
      tokens += response.usage.prompt_token_count;
      cost += response.usage.estimated_cost_usd!;
      Object.assign(results, response.results);
    }
    const keys = Object.keys(rubricFor(input.preset_id, input.custom_rubric));
    return candidates.map((s) =>
      compile(s, Object.fromEntries(keys.map((k) => [k, results['seg_' + s.index + '__' + k]])), threshold, zoom)
    );
  }
  try {
    for (const group of stage.groups) items.push(...await evaluateClip(group.proxyPath, group.segments, false));
    if (input.enable_zoom_rescore !== false) {
      const borderline = items.filter((s) => s.confidence < threshold || (s.keep_prob >= 0.45 && s.keep_prob <= 0.75))
        .sort((a, b) => a.confidence - b.confidence || a.index - b.index).slice(
          0,
          input.max_zoom_rescore_segments ?? 12,
        );
      for (const s of borderline) {
        const group = stage.groups.find((g) => g.segments.some((v) => v.index === s.index))!;
        const path = join(stage.dir, 'zoom-' + s.index + '.mp4');
        await makeProxy(group.sourcePath, path, 4, opts.run, s);
        const [rescored] = await evaluateClip(path, [s], true);
        items[s.index] = rescored;
      }
    }
  } finally {
    await stage.cleanup();
  }
  if (input.preset_id === 'short_form_retention') {
    const hook = items.filter((s) =>
      s.zone === 'auto_keep' && s.shot_role === 'cold_open_hook'
    ).sort((a, b) => (b.scores.hook_power ?? 0) - (a.scores.hook_power ?? 0) || b.keep_prob - a.keep_prob)[0];
    if (hook) {
      [
        hook,
        ...items.filter((s) =>
          s !== hook
        ),
      ].forEach((s, i) => {
        s.order_index = i;
      });
    }
  }
  const now = new Date().toISOString();
  const summary = summarize(items, tokens, cost);
  const plan: VideoCutPlan = {
    schema: VIDEO_CUT_PLAN_SCHEMA,
    plan_ref: 'cut_' + crypto.randomUUID(),
    owner_ref: owner,
    title: input.title ?? (input.source.kind === 'local_file' ? input.source.title : undefined) ?? 'Video rough cut',
    source: input.source,
    preset_id: input.preset_id,
    status: summary.needs_you_count ? 'needs_ruling' : 'ready',
    confidence_threshold: threshold,
    model: GEMINI_DECISION_MODEL,
    version: 1,
    summary,
    segments: items,
    bot_ref: input.bot_ref,
    team_ref: input.team_ref,
    execution_receipts: [],
    created_at: now,
    updated_at: now,
  };
  if (summary.needs_you_count && input.bubble_to_inbox !== false) {
    const id = 'approval:' + plan.plan_ref;
    plan.inbox_triage_ref = id;
    control.store.notifications.set(id, {
      owner_ref: owner,
      notification_id: id,
      category: 'approval_pending',
      sensitivity: 'private',
      title: plan.title,
      full_summary: summary.needs_you_count + ' video segments need a ruling.',
      redacted_preview: 'Video review requested.',
      url: '#/assets?tab=video-cut&plan=' + plan.plan_ref,
      severity: 'info',
      allowed_actions: [],
      revision: 1,
      created_at: now,
      updated_at: now,
    });
  }
  control.store.videoCutPlans.set(plan.plan_ref, plan);
  control.store.onMutation();
  return plan;
}

export function getVideoPlan(control: ControlPlane, owner: string, ref: string) {
  const plan = control.store.videoCutPlans.get(ref);
  if (!plan || plan.owner_ref !== owner) {
    throw new ControlPlaneApiError(404, 'plan_not_found', 'Video plan not found.');
  }
  return plan;
}
function touch(control: ControlPlane, plan: VideoCutPlan) {
  plan.version++;
  plan.updated_at = new Date().toISOString();
  control.store.onMutation();
}
export function applyHumanRulings(
  control: ControlPlane,
  owner: string,
  ref: string,
  input: VideoCutRulingRequest,
  ifMatch?: string,
) {
  assertDecisionWrite(control, owner);
  const plan = getVideoPlan(control, owner, ref);
  if (ifMatch !== undefined && ![String(plan.version), '"' + plan.version + '"'].includes(ifMatch)) {
    throw new ControlPlaneApiError(409, 'stale_version', 'Reload the current plan before ruling.');
  }
  if (!['ready', 'needs_ruling'].includes(plan.status)) {
    throw new ControlPlaneApiError(409, 'invalid_state', 'This plan cannot be revised.');
  }
  const rulings = new Map(input.rulings.map((r) => [r.segment_id, r]));
  if (
    rulings.size !== input.rulings.length ||
    input.rulings.some((r) => !plan.segments.some((s) => s.segment_id === r.segment_id))
  ) throw new ControlPlaneApiError(400, 'invalid_ruling', 'Expected one ruling per known segment.');
  const reordered = input.rulings.filter((r) => r.order_index !== undefined).sort((a, b) =>
    a.order_index! - b.order_index!
  );
  if (new Set(reordered.map((r) => r.order_index)).size !== reordered.length) {
    throw new ControlPlaneApiError(400, 'invalid_ruling', 'Two rulings request the same position.');
  }
  const ordered = plan.segments.filter((s) => !reordered.some((r) => r.segment_id === s.segment_id)).sort((a, b) =>
    a.order_index - b.order_index
  );
  for (const r of reordered) {
    ordered.splice(
      r.order_index!,
      0,
      plan.segments.find((s) => s.segment_id === r.segment_id)!,
    );
  }
  ordered.forEach((s, i) => {
    s.order_index = i;
  });
  plan.confidence_threshold = input.confidence_threshold ?? plan.confidence_threshold;
  for (const s of plan.segments) {
    const r = rulings.get(s.segment_id);
    if (r) {
      s.human_override = r.action;
      s.human_note = r.note;
    }
    assignZone(s, plan.confidence_threshold);
  }
  plan.summary = summarize(plan.segments, plan.summary.estimated_input_tokens, plan.summary.estimated_cost_usd);
  plan.status = plan.summary.needs_you_count ? 'needs_ruling' : 'ready';
  const notice = plan.inbox_triage_ref && control.store.notifications.get(plan.inbox_triage_ref);
  if (notice) {
    notice.full_summary = plan.summary.needs_you_count + ' video segments need a ruling.';
    if (plan.status === 'ready') notice.read_at = new Date().toISOString();
    notice.revision++;
  }
  touch(control, plan);
  return plan;
}

export async function executeVideoPlan(
  control: ControlPlane,
  owner: string,
  ref: string,
  input: VideoCutExecuteRequest,
  key: string,
  room?: Editroom,
) {
  assertDecisionWrite(control, owner);
  const plan = getVideoPlan(control, owner, ref);
  if (!input.confirmed) {
    throw new ControlPlaneApiError(403, 'confirmation_required', 'Explicit owner confirmation is required.');
  }
  if (!['ready', 'executed', 'failed'].includes(plan.status)) {
    throw new ControlPlaneApiError(409, 'invalid_state', 'The plan must be ready and reconciled.');
  }
  if (
    plan.execution_receipts.some((r) => r.target === 'editroom_mcp' && r.status === 'succeeded') &&
    input.target === 'editroom_mcp'
  ) throw new ControlPlaneApiError(409, 'already_executed', 'This plan was already applied to Editroom.');
  keptClips(plan);
  const receipt: VideoCutExecutionReceipt = {
    execution_ref: 'exec_' + crypto.randomUUID(),
    target: input.target,
    idempotency_key: key,
    status: 'unknown',
    applied_clip_ids: [],
    reconcile_required: false,
    executed_at: new Date().toISOString(),
  };
  plan.execution_receipts.push(receipt);
  plan.status = 'executing';
  touch(control, plan);
  let dir: string | undefined;
  const persist = async () => {
    control.store.onMutation();
    if ('flushPersistence' in control.store && typeof control.store.flushPersistence === 'function') {
      await control.store.flushPersistence();
    }
  };
  try {
    await persist();
    let exportPlan = plan;
    if (plan.source.kind === 'artifact_ref') {
      const { artifact, bytes } = control.artifacts.readRawBytes(owner, plan.source.artifact_ref, false);
      const ext =
        ({ 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-matroska': 'mkv' } as Record<
          string,
          string
        >)[artifact.mime];
      if (!ext) throw new ControlPlaneApiError(400, 'invalid_media', 'Unsupported video artifact.');
      // NLE projects reference imported media after execution, so these originals must outlive the render directory.
      const sourceDir = join(BLOB_DIR, 'video-originals', createHash('sha256').update(owner).digest('hex'));
      await mkdir(sourceDir, { recursive: true, mode: 0o700 });
      const path = join(sourceDir, createHash('sha256').update(bytes).digest('hex') + '.' + ext);
      const staging = path + '.' + crypto.randomUUID();
      try {
        await writeFile(staging, bytes, { mode: 0o600, flag: 'wx' });
        await rename(staging, path);
      } finally {
        await rm(staging, { force: true });
      }
      exportPlan = { ...plan, segments: plan.segments.map((s) => ({ ...s, source_ref: path })) };
    }
    assertDecisionWrite(control, owner);
    if (input.target === 'editroom_mcp') {
      await executeEditroom(room ?? connectedEditroom(control, owner), exportPlan, input, receipt, persist);
    } else {
      if (input.target === 'fcpxml') {
        receipt.fcpxml_content = generateFcpxml11(exportPlan);
      } else if (input.target === 'edl') receipt.edl_content = generateCmx3600Edl(plan);
      else {
        dir ??= await mkdtemp(join(tmpdir(), 'lares-cut-'));
        const path = await renderRoughCutMp4(exportPlan, join(dir, 'rough-cut.mp4'), input);
        if (Bun.file(path).size <= MAX_ARTIFACT_BYTES) {
          receipt.output_artifact_ref = control.artifacts.upload(owner, {
            bytes: await readFile(path),
            mime: 'video/mp4',
            title: plan.title + '.mp4',
          }).artifact_ref;
        } else {
          const outputDir = join(BLOB_DIR, 'video-exports', plan.plan_ref);
          await mkdir(outputDir, { recursive: true, mode: 0o700 });
          const destination = join(outputDir, receipt.execution_ref + '.mp4');
          await Bun.write(destination, Bun.file(path));
          receipt.output_path = destination;
        }
      }
      receipt.status = 'succeeded';
    }
    plan.status = receipt.status === 'succeeded' ? 'executed' : 'unknown';
    return receipt;
  } catch (e) {
    receipt.status = 'failed';
    receipt.error_code = e instanceof ControlPlaneApiError ? e.code : 'video_execution_failed';
    receipt.error_message = 'Video execution could not complete.';
    plan.status = 'failed';
    throw new ControlPlaneApiError(
      e instanceof ControlPlaneApiError ? e.status : 502,
      receipt.error_code,
      receipt.error_message,
    );
  } finally {
    touch(control, plan);
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

export async function reconcileVideoPlan(control: ControlPlane, owner: string, ref: string, room?: Editroom) {
  const plan = getVideoPlan(control, owner, ref);
  if (plan.status !== 'unknown') {
    throw new ControlPlaneApiError(409, 'invalid_state', 'Only an uncertain execution can be reconciled.');
  }
  const receipt = plan.execution_receipts.at(-1)!;
  const projected = structuredClone(plan);
  if (receipt.target === 'editroom_mcp') {
    const probe = await reconcileEditroom(room ?? connectedEditroom(control, owner), receipt);
    projected.execution_receipts.at(-1)!.error_message = 'Project inspection found ' +
      probe.observed_clip_ids.length + ' of ' + receipt.applied_clip_ids.length +
      ' acknowledged clips. Completion remains unconfirmed.';
  }
  return projected;
}
