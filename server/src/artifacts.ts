import { isArtifactSensitive } from './assets-hub/uri-resolver.js';
import { assetAndMemoryFor } from './assets-hub/asset-and-memory-service.js';
import { createHash } from 'node:crypto';
import { matchPinyin, pinyinKeys, type PinyinKeys } from '../../packages/contracts/src/pinyin.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  SPATIAL_INDEX_SCHEMA,
  containsHostAbsolutePath,
  formatLaresAssetUri,
  normalizeArtifactThumbPath,
  normalizeDominantHsl,
  type DominantHsl,
  type SpatialAssetCard,
  type SpatialAssetIndexResponse,
} from '../../packages/contracts/src/asset-uri.js';
import { assetCardTags, assetCardTextView } from '../../packages/contracts/src/asset-library.js';
import { ControlPlaneApiError } from './errors.js';
import type { Event, Run, RunStatus, Store } from './core.js';
import { stripSecretText } from './import/secrets.js';
import type { RuntimeStepEvent } from './runtime/registry.js';

/**
 * assistant.run_artifacts.v1：Run 步骤（安全摘要）与成果。
 * 步骤标题只写控制面给的安全摘要，不含原始提示词、推理、凭据或 provider 载荷。
 * 步骤全部完成不等于 Run 成功，Run 终态也不改写 Goal。
 */

export const STEP_KINDS = ['plan', 'think', 'search', 'read', 'tool_call', 'write', 'approval_wait', 'handoff', 'subagent', 'output'] as const;
export type StepKind = (typeof STEP_KINDS)[number];
export type StepStatus = 'running'|'done'|'failed'|'skipped'|'unknown';
export const ARTIFACT_KINDS = ['image', 'audio', 'video', 'document', 'markdown', 'code', 'table', 'web_link', 'file', 'model'] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];
export const MAX_ARTIFACT_BYTES = 8 * 1024 * 1024;
export const STEP_TITLE_CHARS = 120;
const DETAIL_CHARS = 2048;
const DIFF_CHARS = 8192;
const stepKindForTool = (k?: string): StepKind =>
  k === 'read' ? 'read' : k === 'edit' || k === 'delete' || k === 'move' ? 'write' : k === 'search' ? 'search' : k === 'think' ? 'think' : 'tool_call';
export const EXCERPT_CHARS = 280;
export const RECENT_ARTIFACTS = 50;
export const UPLOAD_TITLE_CHARS = 120;
/** assistant.asset_upload.v1 白名单：MIME → kind；model 只收单文件 GLB（glTF 2.0 二进制） */
export const UPLOAD_MIME_KIND: Record<string, ArtifactKind> = {
  'model/gltf-binary': 'model',
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/webp': 'image',
  'image/gif': 'image',
  'audio/mpeg': 'audio',
  'audio/wav': 'audio',
  'audio/ogg': 'audio',
  'video/mp4': 'video',
  'video/webm': 'video',
  'text/markdown': 'markdown',
  'text/plain': 'document',
  'text/csv': 'table',
};
/** 上传内容放在数据目录 blobs/，按内容 sha256 命名（同内容只存一份） */
export const BLOB_DIR = resolve(process.env.PA_BLOB_DIR ?? join(import.meta.dir, '../temp/blobs'));

export type RunStep = {
  schema: 'assistant.run_step.v1';
  step_ref: string;
  run_ref: string;
  seq: number;
  kind: StepKind;
  title: string;
  status: StepStatus;
  started_at: string;
  ended_at?: string;
  tool_name?: string;
  artifact_refs: string[];
  source: 'pa_native'|'hermes'|'control_plane_synth';
  /** 运行时结构化步骤（ACP）：均已脱敏并截断 */
  detail?: string;
  status_raw?: string;
  diff?: { path: string; old_text?: string; new_text: string }[];
  entries?: { content: string; status: string; priority?: string }[];
};

/** 单个 Run 内 ACP 步骤的记录状态（toolCallId → step） */
export type RuntimeStepTracker = {
  tools: Map<string, RunStep>;
  plan?: RunStep;
  think?: RunStep;
};

export type StepSummary = {
  current_kind?: StepKind;
  current_title?: string;
  done: number;
  total?: number;
  source: RunStep['source'];
};

export type ArtifactPreview = {
  width?: number;
  height?: number;
  duration_ms?: number;
  peaks?: number[];
  excerpt?: string;
  language?: string;
  row_count?: number;
  site?: string;
  url?: string;
  poster_ref?: string;
  captions?: Array<{ artifact_ref: string; label: string; srclang?: string; default?: boolean }>;
  dominant_hsl?: DominantHsl;
  thumb_path?: string;
};

export type SpatialIndexQuery = {
  cursor?: string;
  limit?: string;
  kind?: string;
  bot_ref?: string;
  team_ref?: string;
  collection?: string;
  tag?: string;
  q?: string;
  refs?: string;
};

export type SpatialAssetIndexResult = SpatialAssetIndexResponse & {
  revision: number;
};

export type Artifact = {
  schema: 'assistant.artifact.v1';
  artifact_ref: string;
  kind: ArtifactKind;
  title: string;
  mime: string;
  size_bytes: number;
  created_at: string;
  run_ref?: string;
  step_ref?: string;
  bot_ref?: string;
  team_ref?: string;
  goal_ref?: string;
  thread_ref?: string;
  todo_ref?: string;
  tags?: string[];
  collection?: string;
  note?: string;
  revision?: number;
  /** 用户第一次看过的时间；没有就是还没看（收件箱里保持未读） */
  seen_at?: string;
  rating?: 1 | 2 | 3 | 4 | 5;
  trashed_at?: string;
  palette_hsl?: DominantHsl[];
  palette_weights?: number[];
  dup_group?: string;
  pile_ref?: string;
  pile_cover?: boolean;
  pile_order?: number;
  sensitivity: 'public'|'private';
  preview: ArtifactPreview;
  content_path: string;
};

/** 存储形态：多一个 owner 与内容来源（夹具文件名或内联文本），投影时去掉 */
export type StoredArtifact = Artifact & { owner_ref: string; palette?: { hsl: DominantHsl[]; weights: number[]; sampler: string; sample_px: number }; content?: { fixture: string } | { text: string } | { blob: string } };

type CatalogEntry = { file: string; kind: ArtifactKind; mime: string; title: string; preview: ArtifactPreview };

const FIXTURE_DIR = resolve(import.meta.dir, '../fixtures/media');
let catalogCache: CatalogEntry[] | null = null;
export function mediaCatalog(): CatalogEntry[] {
  if (!catalogCache) {
    const path = join(FIXTURE_DIR, 'catalog.json');
    catalogCache = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as CatalogEntry[]) : [];
  }
  return catalogCache;
}
export function fixtureEntry(file: string): CatalogEntry | undefined {
  return mediaCatalog().find((e) => e.file === file);
}
export function fixtureSize(file: string): number {
  return readFileSync(join(FIXTURE_DIR, file)).byteLength;
}

const rid = (p: string) => p + '_' + crypto.randomUUID().replaceAll('-', '').slice(0, 20);
const nowIso = () => new Date().toISOString();
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const ACTIVE = new Set<RunStatus>(['accepted', 'running', 'waiting_approval']);

/** fake 模式脚本：一段步骤及其产出的夹具成果 */
type ScriptStep = { kind: StepKind; title: string; tool?: string; produce?: string[]; link?: { title: string; url: string } };
const LEAD_SCRIPT: ScriptStep[] = [
  { kind: 'plan', title: '拆解任务，列出三个要核对的来源' },
  { kind: 'search', title: '检索相关笔记与日程', tool: 'notes.search' },
  { kind: 'read', title: '阅读 4 条笔记与 2 封邮件摘要', tool: 'notes.read' },
  { kind: 'tool_call', title: '生成配色参考图', tool: 'image.generate', produce: ['dawn-gradient.png'] },
  { kind: 'write', title: '起草运营简报', tool: 'doc.write', produce: ['weekly-brief.md'] },
  { kind: 'output', title: '整理成果并配一段播报', produce: ['morning-loop.mp3'] },
];
const RESEARCH_SCRIPT: ScriptStep[] = [
  { kind: 'search', title: '搜索公开资料', tool: 'web.search', link: { title: '官方文档：上下文打包说明', url: 'https://example.com/docs/context-pack' } },
  { kind: 'read', title: '比对三份来源的日期与结论', tool: 'web.read' },
  { kind: 'write', title: '把结论整理成表', tool: 'sheet.write', produce: ['expense-summary.csv'] },
  { kind: 'output', title: '回传调研笔记给组长', produce: ['research-notes.md'] },
];

export type ArtifactHooks = {
  /** 脚本走完：由控制面把 Run 置为「本次结束」并在会话里贴成果 */
  onScriptEnd(run: Run, artifacts: string[]): void;
  botOf(run: Run): string | undefined;
};

export class ArtifactService {
  /** fake 模式每步时长（ms）；null = 不跑脚本（真实模式改为合成步骤） */
  stepDelayMs: number | null = process.env.HERMES_MODE === 'fake' ? 1100 : null;
  private scripted = new Set<string>();
  private syncing = false;
  private library?: { dupGroupOf(owner: string, ref: string): string | undefined };
  private readonly pinyinCache = new Map<string, PinyinKeys>();

  attachLibrary(library: { dupGroupOf(owner: string, ref: string): string | undefined }) {
    this.library = library;
  }

  constructor(
    private store: Store,
    private schedule: (delayMs: number, fn: () => void) => void,
    private hooks: ArtifactHooks,
  ) {
    assetAndMemoryFor(store);
    store.subscribers.add((event) => this.onEvent(event));
  }

  // ---------- 步骤 ----------

  steps(runRef: string): RunStep[] {
    return this.store.runSteps.get(runRef) ?? [];
  }

  summary(runRef: string): StepSummary | undefined {
    const steps = this.steps(runRef);
    if (!steps.length) return undefined;
    const current = [...steps].reverse().find((s) => s.status === 'running') ?? steps[steps.length - 1];
    const script = this.scripted.has(runRef) ? this.scriptFor(this.store.runs.get(runRef)) : undefined;
    return {
      current_kind: current.kind,
      current_title: current.title,
      done: steps.filter((s) => s.status === 'done').length,
      ...(script ? { total: script.length } : {}),
      source: current.source,
    };
  }

  private correlation(run: Run): Record<string, string> {
    return {
      run_ref: run.ref,
      goal_ref: run.goal_ref,
      owner_ref: run.owner_ref,
      ...(run.team_ref ? { team_ref: run.team_ref } : {}),
      ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
    };
  }

  startStep(run: Run, input: { kind: StepKind; title: string; tool_name?: string; source: RunStep['source']; started_at?: string }) {
    const list = this.store.runSteps.get(run.ref) ?? [];
    this.store.runSteps.set(run.ref, list);
    const step: RunStep = {
      schema: 'assistant.run_step.v1',
      step_ref: rid('step'),
      run_ref: run.ref,
      seq: list.length + 1,
      kind: input.kind,
      title: clip(input.title, STEP_TITLE_CHARS),
      status: 'running',
      started_at: input.started_at ?? nowIso(),
      ...(input.tool_name ? { tool_name: input.tool_name } : {}),
      artifact_refs: [],
      source: input.source,
    };
    list.push(step);
    this.store.emit('run.step_started', run.ref, this.correlation(run), this.stepData(step), run.revision, input.source === 'hermes' ? 'hermes' : input.source === 'pa_native' ? 'pa_native' : 'product');
    return step;
  }

  finishStep(run: Run, step: RunStep, status: Exclude<StepStatus, 'running'>, ended_at = nowIso()) {
    if (step.status !== 'running') return;
    step.status = status;
    step.ended_at = ended_at;
    this.store.emit('run.step_finished', run.ref, this.correlation(run), this.stepData(step), run.revision, step.source === 'hermes' ? 'hermes' : 'product');
  }

  private stepData(step: RunStep) {
    return { step_ref: step.step_ref, seq: step.seq, kind: step.kind, status: step.status, title: step.title };
  }

  /**
   * 记录运行时（ACP）的结构化步骤：tool_call 开步骤，tool_call_update 原地更新，plan 维护一条清单步骤，
   * agent_thought_chunk 累积进一条 think 步骤。所有文本先脱敏再截断；运行时自报的状态不等于 Run 成功。
   */
  recordRuntimeStep(run: Run, tracker: RuntimeStepTracker, ev: RuntimeStepEvent) {
    const safe = (text: string, n: number) => clip(stripSecretText(text).text, n);
    const touch = (step: RunStep) => {
      this.store.emit('run.step_updated', run.ref, this.correlation(run), this.stepData(step), run.revision, 'product');
    };
    if (ev.type === 'thought') {
      let step = tracker.think;
      if (!step) {
        step = this.startStep(run, { kind: 'think', title: '思考', source: 'control_plane_synth' });
        tracker.think = step;
      }
      step.detail = safe(((step.detail ?? '') + ev.text).slice(-4096), DETAIL_CHARS);
      touch(step);
      return;
    }
    if (ev.type === 'plan') {
      let step = tracker.plan;
      if (!step) {
        step = this.startStep(run, { kind: 'plan', title: '计划', source: 'control_plane_synth' });
        tracker.plan = step;
      }
      step.entries = ev.entries.map((e) => ({
        content: safe(e.content, 300),
        status: e.status,
        ...(e.priority ? { priority: e.priority } : {}),
      }));
      const done = step.entries.filter((e) => e.status === 'completed').length;
      step.title = clip(`计划 ${done}/${step.entries.length}`, STEP_TITLE_CHARS);
      touch(step);
      return;
    }
    let step = tracker.tools.get(ev.toolCallId);
    if (!step) {
      // tool_call_update 先于 tool_call 到达时也开一条，避免丢信息
      step = this.startStep(run, {
        kind: stepKindForTool(ev.kind),
        title: safe(ev.title ?? ev.kind ?? '工具调用', STEP_TITLE_CHARS),
        ...(ev.kind ? { tool_name: ev.kind } : {}),
        source: 'control_plane_synth',
      });
      tracker.tools.set(ev.toolCallId, step);
    } else if (ev.title) {
      step.title = safe(ev.title, STEP_TITLE_CHARS);
    }
    if (ev.status) step.status_raw = ev.status;
    if (ev.detail) step.detail = safe(ev.detail, DETAIL_CHARS);
    if (ev.diff?.length) {
      step.diff = ev.diff.map((d) => ({
        path: safe(d.path, 300),
        ...(d.old_text !== undefined ? { old_text: safe(d.old_text, DIFF_CHARS) } : {}),
        new_text: safe(d.new_text, DIFF_CHARS),
      }));
    }
    if (ev.status === 'completed') this.finishStep(run, step, 'done');
    else if (ev.status === 'failed') this.finishStep(run, step, 'failed');
    else touch(step);
  }

  /** 回合结束：仍在跑的步骤收尾。计划/思考算已交付；工具没收到终态则标 unknown（不猜成功）。 */
  closeRuntimeSteps(run: Run, tracker: RuntimeStepTracker, outcome: 'done'|'unknown'|'failed') {
    for (const step of this.steps(run.ref)) {
      if (step.status !== 'running') continue;
      const soft = (step === tracker.plan || step === tracker.think) && outcome === 'done';
      this.finishStep(run, step, soft ? 'done' : 'unknown');
    }
  }

  // ---------- 成果 ----------

  createArtifact(
    owner: string,
    input: Omit<Artifact, 'schema'|'artifact_ref'|'content_path'|'created_at'|'size_bytes'|'mime'|'preview'> &
      Partial<Pick<Artifact, 'created_at'|'mime'|'preview'|'size_bytes'>> & { content?: StoredArtifact['content'] },
    run?: Run,
  ): StoredArtifact {
    const ref = rid('art');
    let size = input.size_bytes ?? 0;
    if (input.content && 'text' in input.content) size = Buffer.byteLength(input.content.text);
    if (input.content && 'fixture' in input.content) size = fixtureSize(input.content.fixture);
    if (input.content && 'blob' in input.content) size = input.size_bytes ?? 0;
    if (size > MAX_ARTIFACT_BYTES) throw new ControlPlaneApiError(413, 'artifact_too_large', 'Artifact exceeds max_artifact_bytes.');
    const preview = { ...(input.preview ?? {}) };
    if (preview.excerpt) preview.excerpt = clip(preview.excerpt, EXCERPT_CHARS);
    if (preview.peaks) preview.peaks = preview.peaks.slice(0, 64);
    if (preview.dominant_hsl !== undefined) {
      const normalizedHsl = normalizeDominantHsl(preview.dominant_hsl);
      if (normalizedHsl) preview.dominant_hsl = normalizedHsl;
      else delete preview.dominant_hsl;
    }
    if (preview.thumb_path !== undefined) {
      const normalizedThumb = normalizeArtifactThumbPath(preview.thumb_path);
      if (normalizedThumb) preview.thumb_path = normalizedThumb;
      else delete preview.thumb_path;
    }
    const artifact: StoredArtifact = {
      schema: 'assistant.artifact.v1',
      artifact_ref: ref,
      kind: input.kind,
      title: clip(input.title, 120),
      mime: input.mime ?? 'application/octet-stream',
      size_bytes: size,
      created_at: input.created_at ?? nowIso(),
      ...(input.run_ref ? { run_ref: input.run_ref } : {}),
      ...(input.step_ref ? { step_ref: input.step_ref } : {}),
      ...(input.bot_ref ? { bot_ref: input.bot_ref } : {}),
      ...(input.team_ref ? { team_ref: input.team_ref } : {}),
      ...(input.goal_ref ? { goal_ref: input.goal_ref } : {}),
      ...(input.thread_ref ? { thread_ref: input.thread_ref } : {}),
      ...(input.todo_ref ? { todo_ref: input.todo_ref } : {}),
      ...(input.tags?.length ? { tags: [...input.tags].slice(0, 8) } : {}),
      ...(input.collection ? { collection: clip(input.collection, 48) } : {}),
      ...(input.note ? { note: clip(input.note, 400) } : {}),
      revision: input.revision ?? 1,
      sensitivity: input.sensitivity,
      preview,
      content_path: `/v1/artifacts/${ref}/content`,
      owner_ref: owner,
      ...(input.content ? { content: input.content } : {}),
    };
    this.snapshotVersion(artifact);
    this.store.artifacts.set(ref, artifact);
    this.store.emit(
      'artifact.created',
      ref,
      { ...(run ? this.correlation(run) : { owner_ref: owner }), artifact_ref: ref, ...(artifact.bot_ref ? { bot_ref: artifact.bot_ref } : {}), ...(artifact.team_ref ? { team_ref: artifact.team_ref } : {}) },
      { kind: artifact.kind, title: artifact.title, ...(artifact.run_ref ? { run_ref: artifact.run_ref } : {}), ...(artifact.step_ref ? { step_ref: artifact.step_ref } : {}) },
    );
    return artifact;
  }

  snapshotVersion(artifact: StoredArtifact) {
    const { owner_ref, content, revision, ...metadata } = artifact;
    assetAndMemoryFor(this.store).publish(owner_ref, artifact.artifact_ref, artifact.title, {
      ...metadata, ...(isArtifactSensitive(artifact) ? { sensitive_path_blocked: true } : {}), ...(content && 'text' in content ? { text: content.text } : {}),
    }, artifact.sensitivity !== 'public');
  }

  restoreSnapshot(owner: string, ref: string, data: Record<string, unknown>) {
    const current = this.require(owner, ref);
    const { text, ...metadata } = data;
    const next: StoredArtifact = { ...metadata as Artifact, owner_ref: owner, artifact_ref: ref,
      content: typeof text === 'string' ? { text } : current.content, revision: (current.revision ?? 1) + 1 };
    this.store.artifacts.set(ref, next);
    this.store.emit('artifact.updated', ref, { owner_ref: owner, artifact_ref: ref }, { revision: next.revision });
  }

  /** 以夹具文件建成果（kind / mime / preview 来自 catalog.json） */
  fromFixture(owner: string, file: string, link: Partial<Pick<Artifact, 'run_ref'|'step_ref'|'bot_ref'|'team_ref'|'goal_ref'|'created_at'|'sensitivity'|'title'>> = {}, run?: Run) {
    const entry = fixtureEntry(file);
    if (!entry) return undefined;
    return this.createArtifact(
      owner,
      {
        kind: entry.kind,
        title: link.title ?? entry.title,
        mime: entry.mime,
        preview: entry.preview,
        sensitivity: link.sensitivity ?? 'public',
        content: { fixture: file },
        ...link,
      },
      run,
    );
  }

  webLink(owner: string, title: string, url: string, link: Partial<Pick<Artifact, 'run_ref'|'step_ref'|'bot_ref'|'team_ref'|'goal_ref'|'created_at'>> = {}, run?: Run) {
    const site = new URL(url).hostname;
    return this.createArtifact(owner, { kind: 'web_link', title, mime: 'text/uri-list', sensitivity: 'public', preview: { site, url }, ...link }, run);
  }

  project(a: StoredArtifact, locked: boolean): Artifact {
    const { owner_ref: _o, content: _c, palette, palette_hsl: _paletteHsl, palette_weights: _paletteWeights, dup_group: _dupGroup, content_digest: _contentDigest, pile_ref: _pileRef, pile_cover: _pileCover, pile_order: _pileOrder, ...rest } = a as StoredArtifact & Record<string, unknown>;
    const preview = { ...rest.preview };
    const masked = locked && a.sensitivity === 'private';
    if (masked) {
      delete preview.excerpt;
      delete preview.peaks;
    }
    const projection = {
      ...rest,
      ...(masked ? { note: undefined } : {}),
      ...(a.rating ? { rating: a.rating } : {}),
      ...(a.trashed_at ? { trashed_at: a.trashed_at } : {}),
      ...(a.seen_at ? { seen_at: a.seen_at } : {}),
      ...(!masked && a.pile_ref ? { pile_ref: a.pile_ref } : {}),
      ...(!masked && a.pile_cover !== undefined ? { pile_cover: a.pile_cover } : {}),
      ...(!masked && a.pile_order !== undefined ? { pile_order: a.pile_order } : {}),
      ...(!masked && palette ? { palette_hsl: palette.hsl.map((h) => [...h] as DominantHsl), palette_weights: [...palette.weights] } : {}),
      ...(!masked && this.library ? (this.library.dupGroupOf(a.owner_ref, a.artifact_ref) ? { dup_group: this.library.dupGroupOf(a.owner_ref, a.artifact_ref) } : {}) : {}),
      revision: rest.revision ?? 1,
      preview: { ...preview, ...(preview.peaks ? { peaks: [...preview.peaks] } : {}) },
    };
    return projection;
  }

  private owned(owner: string) {
    return [...this.store.artifacts.values()].filter((a) => a.owner_ref === owner).sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : a.artifact_ref < b.artifact_ref ? 1 : -1));
  }

  recent(owner: string, locked: boolean) {
    return this.owned(owner).slice(0, RECENT_ARTIFACTS).map((a) => this.project(a, locked));
  }

  list(owner: string, locked: boolean, q: { run_ref?: string; bot_ref?: string; team_ref?: string; thread_ref?: string; todo_ref?: string; tag?: string; collection?: string; kind?: string; cursor?: string; limit?: string }) {
    if (q.kind && !ARTIFACT_KINDS.includes(q.kind as ArtifactKind)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown artifact kind: ${q.kind}.`);
    }
    const limitNum = Number(q.limit);
    const limit = Number.isFinite(limitNum) && limitNum > 0 ? Math.min(100, Math.floor(limitNum)) : 50;
    const offset = q.cursor && /^\d+$/.test(q.cursor) ? Number(q.cursor) : 0;
    const wantTag = q.tag?.trim().replace(/^#+/, '').toLowerCase();
    const all = this.owned(owner).filter(
      (a) =>
        (!q.run_ref || a.run_ref === q.run_ref) &&
        (!q.bot_ref || a.bot_ref === q.bot_ref) &&
        (!q.team_ref || a.team_ref === q.team_ref) &&
        (!q.thread_ref || a.thread_ref === q.thread_ref) &&
        (!q.todo_ref || a.todo_ref === q.todo_ref) &&
        (!q.collection || a.collection === q.collection) &&
        (!wantTag || (a.tags ?? []).some((t) => t.toLowerCase() === wantTag)) &&
        (!q.kind || a.kind === q.kind),
    );
    const page = all.slice(offset, offset + limit);
    return { artifacts: page.map((a) => this.project(a, locked)), next_cursor: offset + limit < all.length ? String(offset + limit) : null };
  }

  patch(
    owner: string,
    ref: string,
    input: { tags?: string[]; collection?: string | null; note?: string | null; todo_ref?: string | null; thread_ref?: string | null; seen?: boolean },
    expectedRevision: number | undefined,
    locked: boolean,
  ): Artifact {
    if (locked) throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before editing artifacts.', false, 'unlock_device');
    const a = this.require(owner, ref);
    const curRev = a.revision ?? 1;
    if (expectedRevision !== undefined && (!Number.isFinite(expectedRevision) || expectedRevision !== curRev)) {
      throw new ControlPlaneApiError(412, 'revision_conflict', `Artifact revision mismatch (expected ${expectedRevision}, got ${curRev}).`, false, 'refresh_artifact');
    }
    if (input.tags !== undefined) {
      const seen = new Set<string>();
      const clean: string[] = [];
      for (const raw of input.tags) {
        const tag = String(raw).trim().replace(/^#+/, '').slice(0, 24);
        if (!tag) continue;
        const low = tag.toLowerCase();
        if (seen.has(low)) continue;
        seen.add(low);
        clean.push(tag);
        if (clean.length >= 8) break;
      }
      a.tags = clean;
    }
    if (input.collection !== undefined) {
      a.collection = input.collection ? clip(stripSecretText(input.collection.trim()).text, 48) : undefined;
    }
    if (input.note !== undefined) {
      a.note = input.note ? clip(stripSecretText(input.note.trim()).text, 400) : undefined;
    }
    if (input.todo_ref !== undefined) a.todo_ref = input.todo_ref || undefined;
    if (input.thread_ref !== undefined) a.thread_ref = input.thread_ref || undefined;
    if (input.seen !== undefined) a.seen_at = input.seen ? (a.seen_at ?? nowIso()) : undefined;
    a.revision = curRev + 1;
    this.store.emit('artifact.updated', ref, { owner_ref: owner, artifact_ref: ref }, { revision: a.revision });
    return this.project(a, false);
  }

  /**
   * 上传：原始字节 + 声明的 MIME。白名单、魔数、大小都在这里核对；写入一律 private。
   * 调用方负责鉴权、写入开关与幂等。
   */
  upload(owner: string, input: { bytes: Uint8Array; mime: string; title?: string }): StoredArtifact {
    const mime = input.mime.split(';')[0].trim().toLowerCase();
    const kind = UPLOAD_MIME_KIND[mime];
    if (!kind) throw new ControlPlaneApiError(415, 'unsupported_media_type', `Content-Type ${mime || '(empty)'} is not in the upload allow-list.`);
    const { bytes } = input;
    if (!bytes.byteLength) throw new ControlPlaneApiError(400, 'invalid_argument', 'Upload body is empty.');
    if (bytes.byteLength > MAX_ARTIFACT_BYTES) throw new ControlPlaneApiError(413, 'artifact_too_large', 'Artifact exceeds max_artifact_bytes.');
    const why = sniff(mime, bytes);
    if (why) throw new ControlPlaneApiError(415, 'content_mismatch', why);
    const sha = createHash('sha256').update(bytes).digest('hex');
    mkdirSync(BLOB_DIR, { recursive: true });
    const path = join(BLOB_DIR, sha);
    if (!existsSync(path)) writeFileSync(path, bytes);
    const rawTitle = (input.title ?? '').replace(/[\u0000-\u001f]/g, ' ').trim();
    return this.createArtifact(owner, {
      kind,
      title: clip(rawTitle || `上传的${KIND_WORD[kind] ?? '文件'}`, UPLOAD_TITLE_CHARS),
      mime,
      size_bytes: bytes.byteLength,
      sensitivity: 'private',
      preview: previewOf(kind, mime, bytes),
      content: { blob: sha },
    });
  }

  require(owner: string, ref: string) {
    const a = this.store.artifacts.get(ref);
    if (!a || a.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Artifact not found.');
    return a;
  }

  spatialIndex(owner: string, locked: boolean, q: SpatialIndexQuery = {}): SpatialAssetIndexResult {
    if (q.kind && !ARTIFACT_KINDS.includes(q.kind as ArtifactKind)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown artifact kind: ${q.kind}.`);
    }
    const limitNum = Number(q.limit);
    const limit = Number.isFinite(limitNum) && limitNum > 0 ? Math.min(2000, Math.floor(limitNum)) : 200;
    const offset = q.cursor && /^\d+$/.test(q.cursor) ? Number(q.cursor) : 0;
    const wantTag = q.tag?.trim().replace(/^#+/, '').toLowerCase();
    const needle = q.q?.trim().toLowerCase();

    const refs = q.refs === undefined ? undefined : q.refs.split(',').filter(Boolean);
    if (refs && (refs.length < 1 || refs.length > 200 || refs.some((ref) => !/^art_[A-Za-z0-9_-]{3,80}$/.test(ref)))) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'refs must contain 1-200 art_* references.');
    }
    const owned = this.owned(owner);
    const revision = owned.reduce((acc, item) => acc + (item.revision ?? 1), 0);

    const matched = owned.filter((a) => {
      if (refs && !refs.includes(a.artifact_ref)) return false;
      if (q.kind && a.kind !== q.kind) return false;
      if (q.bot_ref && a.bot_ref !== q.bot_ref) return false;
      if (q.team_ref && a.team_ref !== q.team_ref) return false;
      if (q.collection && a.collection !== q.collection) return false;
      if (wantTag && !(a.tags ?? []).some((t) => t.toLowerCase() === wantTag)) return false;
      if (needle) {
        const masked = locked && a.sensitivity === 'private';
        const hayParts = [a.artifact_ref, a.title, a.kind, a.mime, a.collection ?? '', ...(a.tags ?? [])];
        if (!masked) {
          if (a.preview.excerpt) hayParts.push(a.preview.excerpt);
          if (a.note) hayParts.push(a.note);
        }
        const haystack = hayParts.join(' ').toLowerCase();
        if (!haystack.includes(needle)) {
          if (!/^[a-z]+$/.test(needle)) return false;
          let keys = this.pinyinCache.get(a.title);
          if (!keys) {
            keys = pinyinKeys(a.title);
            if (this.pinyinCache.size >= 2000) {
              const oldest = this.pinyinCache.keys().next().value;
              if (oldest) this.pinyinCache.delete(oldest);
            }
            this.pinyinCache.set(a.title, keys);
          }
          if (!matchPinyin(needle, keys)) return false;
        }
      }
      return true;
    });

    const page = matched.slice(offset, offset + limit);
    const items: SpatialAssetCard[] = page.map((a) => {
      const masked = locked && a.sensitivity === 'private';
      const safeTitle = sanitizeSpatialText(a.title, a.artifact_ref, 200) ?? a.artifact_ref;
      const safeTags = assetCardTags(a.tags);
      const safeCollection = assetCardTextView(a.collection, 120);
      const safeExcerpt = !masked && a.preview.excerpt ? sanitizeSpatialExcerpt(a.preview.excerpt) : undefined;
      const dominantHsl = normalizeDominantHsl(a.preview.dominant_hsl) ?? computeDominantHsl(a.kind, a.artifact_ref);
      const thumbCandidate =
        a.preview.thumb_path ??
        (isThumbCapable(a) ? `/v1/artifacts/${encodeURIComponent(a.artifact_ref)}/thumb` : undefined);
      const thumbPath = !masked ? normalizeArtifactThumbPath(thumbCandidate) : undefined;
      const safeUrl =
        a.kind === 'web_link' && typeof a.preview.url === 'string' && /^https?:\/\/[^\s]+$/i.test(a.preview.url)
          ? a.preview.url.slice(0, 2048)
          : undefined;
      const safeLanguage = sanitizeSpatialText(a.preview.language, undefined, 48);
      const safeSite = sanitizeSpatialText(a.preview.site, undefined, 120);
      const safePosterRef = sanitizeSpatialText(a.preview.poster_ref, undefined, 96);

      return {
        artifact_ref: a.artifact_ref,
        agent_uri: formatLaresAssetUri(a.artifact_ref),
        kind: a.kind,
        title: safeTitle,
        mime: a.mime,
        size_bytes: a.size_bytes,
        created_at: a.created_at,
        ...(typeof a.preview.width === 'number' && a.preview.width > 0 ? { width: Math.round(a.preview.width) } : {}),
        ...(typeof a.preview.height === 'number' && a.preview.height > 0 ? { height: Math.round(a.preview.height) } : {}),
        ...(typeof a.preview.duration_ms === 'number' && a.preview.duration_ms >= 0
          ? { duration_ms: a.preview.duration_ms }
          : {}),
        dominant_hsl: dominantHsl,
        sensitivity: a.sensitivity,
        ...(safeTags && safeTags.length > 0 ? { tags: safeTags } : {}),
        ...(safeCollection ? { collection: safeCollection } : {}),
        ...(a.bot_ref ? { bot_ref: a.bot_ref } : {}),
        ...(a.run_ref ? { run_ref: a.run_ref } : {}),
        ...(a.team_ref ? { team_ref: a.team_ref } : {}),
        ...(a.thread_ref ? { thread_ref: a.thread_ref } : {}),
        ...(a.todo_ref ? { todo_ref: a.todo_ref } : {}),
        ...(thumbPath ? { thumb_path: thumbPath } : {}),
        content_path: a.content_path,
        revision: a.revision ?? 1,
        ...(a.rating ? { rating: a.rating } : {}),
        ...(a.trashed_at ? { trashed_at: a.trashed_at } : {}),
        ...(a.seen_at ? { seen_at: a.seen_at } : {}),
        ...(!masked && a.pile_ref ? { pile_ref: a.pile_ref } : {}),
        ...(!masked && a.pile_cover !== undefined ? { pile_cover: a.pile_cover } : {}),
        ...(!masked && a.pile_order !== undefined ? { pile_order: a.pile_order } : {}),
        ...(!masked && a.palette ? { palette_hsl: a.palette.hsl.map((h) => [...h] as DominantHsl), palette_weights: [...a.palette.weights] } : {}),
        ...(!masked ? (this.library?.dupGroupOf(owner, a.artifact_ref) ? { dup_group: this.library.dupGroupOf(owner, a.artifact_ref) } : {}) : {}),
        ...(safeExcerpt ? { excerpt: safeExcerpt } : {}),
        ...(safeLanguage ? { language: safeLanguage } : {}),
        ...(typeof a.preview.row_count === 'number' && Number.isInteger(a.preview.row_count) && a.preview.row_count >= 0
          ? { row_count: a.preview.row_count }
          : {}),
        ...(safeSite ? { site: safeSite } : {}),
        ...(safeUrl ? { url: safeUrl } : {}),
        ...(safePosterRef ? { poster_ref: safePosterRef } : {}),
      };
    });

    const nextCursor = offset + page.length < matched.length ? String(offset + page.length) : null;
    return {
      schema: SPATIAL_INDEX_SCHEMA,
      items,
      total: matched.length,
      cursor: String(offset),
      next_cursor: nextCursor,
      has_more: nextCursor !== null,
      device_locked: locked,
      revision,
    };
  }

  readRawBytes(owner: string, ref: string, locked: boolean): { artifact: StoredArtifact; bytes: Uint8Array<ArrayBuffer> } {
    const a = this.require(owner, ref);
    if (locked && a.sensitivity === 'private') {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; private artifact content is unavailable.', false, 'unlock_device');
    }
    if (!a.content) throw new ControlPlaneApiError(404, 'no_content', 'Artifact has no stored content.');
    const bytes: Uint8Array<ArrayBuffer> =
      'text' in a.content
        ? new TextEncoder().encode(a.content.text)
        : 'blob' in a.content
          ? Uint8Array.from(readBlob(a.content.blob))
          : Uint8Array.from(readFileSync(join(FIXTURE_DIR, a.content.fixture)));
    return { artifact: a, bytes };
  }

  thumbnail(owner: string, ref: string, locked: boolean, width?: number): Response {
    const a = this.require(owner, ref);
    if (locked && a.sensitivity === 'private') {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; private artifact thumbnail is unavailable.', false, 'unlock_device');
    }
    if (width !== undefined && (!Number.isFinite(width) || width <= 0)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Thumbnail width must be a positive number.');
    }

    let target: StoredArtifact = a;
    let bytes: Uint8Array<ArrayBuffer>;
    if (a.content) {
      ({ artifact: target, bytes } = this.readRawBytes(owner, ref, locked));
    } else if (a.preview.poster_ref) {
      ({ artifact: target, bytes } = this.readRawBytes(owner, a.preview.poster_ref, locked));
    } else {
      throw new ControlPlaneApiError(404, 'no_content', 'Artifact has no stored thumbnail content.');
    }

    const headers: Record<string, string> = {
      'content-type': target.mime,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=600',
      'content-length': String(bytes.byteLength),
      'access-control-allow-origin': '*',
    };
    if (/svg|html/i.test(target.mime)) headers['content-security-policy'] = 'sandbox';
    if (width !== undefined) {
      headers['x-lares-thumb-width'] = String(Math.max(32, Math.min(2048, Math.round(width))));
    }
    return new Response(bytes, { status: 200, headers });
  }

  content(owner: string, ref: string, locked: boolean, range: string | null): Response {
    const { artifact: a, bytes } = this.readRawBytes(owner, ref, locked);
    const headers: Record<string, string> = {
      'content-type': a.mime,
      'x-content-type-options': 'nosniff',
      'accept-ranges': 'bytes',
      'cache-control': 'private, max-age=300',
      'access-control-allow-origin': '*',
      'access-control-expose-headers': 'Content-Range, Accept-Ranges, Content-Length',
    };
    if (/svg|html/i.test(a.mime)) headers['content-security-policy'] = 'sandbox';
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!m || (m[1] === '' && m[2] === '')) {
        return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${bytes.length}` } });
      }
      let start: number;
      let end: number;
      if (m[1] === '') {
        start = Math.max(0, bytes.length - Number(m[2]));
        end = bytes.length - 1;
      } else {
        start = Number(m[1]);
        end = m[2] === '' ? bytes.length - 1 : Math.min(Number(m[2]), bytes.length - 1);
      }
      if (start >= bytes.length || start > end) {
        return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${bytes.length}` } });
      }
      return new Response(bytes.slice(start, end + 1), {
        status: 206,
        headers: { ...headers, 'content-range': `bytes ${start}-${end}/${bytes.length}`, 'content-length': String(end - start + 1) },
      });
    }
    return new Response(bytes, { status: 200, headers: { ...headers, 'content-length': String(bytes.length) } });
  }

  // ---------- fake 脚本 ----------

  private scriptFor(run?: Run): ScriptStep[] | undefined {
    if (!run) return undefined;
    return run.role === 'researcher' ? RESEARCH_SCRIPT : LEAD_SCRIPT;
  }

  /** 受理成功后调用：fake 模式跑脚本，真实模式只合成「受理」一段 */
  onRunStarted(run: Run) {
    if (this.stepDelayMs === null) {
      this.syncSynth(run);
      return;
    }
    if (!ACTIVE.has(run.status)) return;
    this.scripted.add(run.ref);
    const script = this.scriptFor(run)!;
    const produced: string[] = [];
    const delay = this.stepDelayMs;
    const advance = (i: number) => {
      const live = this.store.runs.get(run.ref);
      if (!live || !ACTIVE.has(live.status)) return this.halt(run.ref);
      const spec = script[i];
      const step = this.startStep(live, { kind: spec.kind, title: spec.title, tool_name: spec.tool, source: 'hermes' });
      // 步长在 0.8–2 倍之间按序号错开，避免所有 Run 同拍
      const stepDelay = Math.round(delay * (0.8 + ((i * 37 + run.ref.length) % 12) / 10));
      this.schedule(stepDelay, () => {
        const cur = this.store.runs.get(run.ref);
        if (!cur || !ACTIVE.has(cur.status)) return this.halt(run.ref);
        const bot_ref = this.hooks.botOf(cur);
        const link = { run_ref: cur.ref, step_ref: step.step_ref, goal_ref: cur.goal_ref, ...(bot_ref ? { bot_ref } : {}), ...(cur.team_ref ? { team_ref: cur.team_ref } : {}) };
        for (const file of spec.produce ?? []) {
          const a = this.fromFixture(cur.owner_ref, file, link, cur);
          if (a) {
            step.artifact_refs.push(a.artifact_ref);
            produced.push(a.artifact_ref);
          }
        }
        if (spec.link) {
          const a = this.webLink(cur.owner_ref, spec.link.title, spec.link.url, link, cur);
          step.artifact_refs.push(a.artifact_ref);
          produced.push(a.artifact_ref);
        }
        this.finishStep(cur, step, 'done');
        if (i + 1 < script.length) advance(i + 1);
        else {
          this.scripted.delete(run.ref);
          this.hooks.onScriptEnd(cur, produced);
        }
      });
    };
    advance(0);
  }

  /** Run 离开活动状态：运行中的步骤记为 skipped（脚本）或按终态收尾（合成） */
  private halt(runRef: string) {
    const run = this.store.runs.get(runRef);
    this.scripted.delete(runRef);
    if (!run) return;
    for (const s of this.steps(runRef)) if (s.status === 'running') this.finishStep(run, s, 'skipped');
  }

  private onEvent(event: Event) {
    if (event.event_type === 'artifact.updated') {
      const artifact = this.store.artifacts.get(event.aggregate_ref);
      if (artifact) this.snapshotVersion(artifact);
    }
    if (this.syncing || event.event_type.startsWith('run.step_') || event.event_type === 'artifact.created') return;
    const ref = event.correlation.run_ref ?? event.aggregate_ref;
    const run = this.store.runs.get(ref);
    if (!run) return;
    this.syncing = true;
    try {
      if (this.scripted.has(run.ref)) {
        if (!ACTIVE.has(run.status)) this.halt(run.ref);
      } else {
        this.syncSynth(run);
      }
    } finally {
      this.syncing = false;
    }
  }

  /** 真实模式：只按状态合成三段，source = control_plane_synth；已有运行时步骤的 Run 不合成 */
  syncSynth(run: Run) {
    if (this.stepDelayMs !== null) return;
    const steps = this.steps(run.ref);
    if (steps.some((s) => s.source === 'hermes')) return;
    if (!steps.length) {
      const s = this.startStep(run, { kind: 'plan', title: '控制面受理', source: 'control_plane_synth', started_at: run.created_at });
      this.finishStep(run, s, 'done', run.created_at);
    }
    const current = () => this.steps(run.ref).find((s) => s.status === 'running');
    const ended = this.steps(run.ref).some((s) => s.kind === 'output');
    if (ended) return;
    if (run.status === 'running' || run.status === 'waiting_approval') {
      if (!current()) this.startStep(run, { kind: 'tool_call', title: 'Hermes 运行中（未上报细步骤）', source: 'control_plane_synth' });
      return;
    }
    if (run.status === 'accepted') return;
    const open = current();
    const terminal: Record<string, Exclude<StepStatus, 'running'>> = {
      completed: 'done',
      failed: 'failed',
      permission_denied: 'failed',
      cancelled: 'skipped',
      unknown: 'unknown',
      reconcile_required: 'unknown',
    };
    if (open) this.finishStep(run, open, terminal[run.status] ?? 'unknown');
    if (run.status === 'unknown' || run.status === 'reconcile_required') return;
    const out = this.startStep(run, { kind: 'output', title: '本次结束', source: 'control_plane_synth' });
    this.finishStep(run, out, run.status === 'completed' ? 'done' : terminal[run.status] ?? 'unknown');
  }
}

const KIND_WORD: Partial<Record<ArtifactKind, string>> = { model: '3D 模型', image: '图片', audio: '音频', video: '视频', markdown: '文档', document: '文本', table: '表格' };

function readBlob(sha: string): Buffer {
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new ControlPlaneApiError(404, 'no_content', 'Artifact has no stored content.');
  const path = join(BLOB_DIR, sha);
  if (!existsSync(path)) throw new ControlPlaneApiError(404, 'no_content', 'Artifact content is missing on this control plane.');
  return readFileSync(path);
}

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
const u32 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at, true);

/** 按魔数核对声明的类型；返回拒绝原因，通过返回 undefined */
export function sniff(mime: string, b: Uint8Array): string | undefined {
  const head = (n: number) => (b.byteLength >= n ? true : false);
  switch (mime) {
    case 'model/gltf-binary': {
      if (!head(20) || ascii(b, 0, 4) !== 'glTF') return 'Not a GLB file (missing glTF header).';
      if (u32(b, 4) !== 2) return 'Only glTF 2.0 binary is supported.';
      if (u32(b, 8) !== b.byteLength) return 'GLB length field does not match the body size.';
      if (ascii(b, 16, 4) !== 'JSON') return 'GLB first chunk must be JSON.';
      return undefined;
    }
    case 'image/png':
      return head(8) && b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' ? undefined : 'Not a PNG image.';
    case 'image/jpeg':
      return head(3) && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? undefined : 'Not a JPEG image.';
    case 'image/webp':
      return head(12) && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP' ? undefined : 'Not a WebP image.';
    case 'image/gif':
      return head(6) && ascii(b, 0, 4) === 'GIF8' ? undefined : 'Not a GIF image.';
    case 'audio/mpeg':
      return head(3) && (ascii(b, 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) ? undefined : 'Not an MP3 file.';
    case 'audio/wav':
      return head(12) && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WAVE' ? undefined : 'Not a WAV file.';
    case 'audio/ogg':
      return head(4) && ascii(b, 0, 4) === 'OggS' ? undefined : 'Not an Ogg file.';
    case 'video/mp4':
      return head(8) && ascii(b, 4, 4) === 'ftyp' ? undefined : 'Not an MP4 file.';
    case 'video/webm':
      return head(4) && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 ? undefined : 'Not a WebM file.';
    default: {
      // 文本类：必须是 UTF-8 且不含 NUL
      if (b.includes(0)) return 'Text upload contains binary data.';
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(b);
        return undefined;
      } catch {
        return 'Text upload is not valid UTF-8.';
      }
    }
  }
}

const KIND_HUE_BASE: Record<ArtifactKind, number> = {
  image: 208,
  video: 262,
  audio: 172,
  document: 34,
  markdown: 220,
  code: 196,
  table: 146,
  web_link: 238,
  file: 215,
  model: 286,
};

function isThumbCapable(artifact: StoredArtifact): boolean {
  return (
    artifact.kind === 'image' ||
    artifact.mime.startsWith('image/') ||
    Boolean(artifact.preview.poster_ref) ||
    Boolean(artifact.preview.thumb_path)
  );
}

function stripControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? ' ' : value[i];
  }
  return out;
}

function sanitizeSpatialText(raw: string | undefined, fallback: string | undefined, maxLen: number): string | undefined {
  return assetCardTextView(raw, maxLen) ?? fallback;
}

function sanitizeSpatialExcerpt(raw: string): string | undefined {
  const cleaned = stripSecretText(raw).text.slice(0, EXCERPT_CHARS);
  if (!cleaned || containsHostAbsolutePath(cleaned, false)) return undefined;
  return cleaned;
}

/**
 * Deterministic non-hex dominant HSL tuple `[h, s, l]` derived from artifact kind and bytes/seed.
 * Keeps Overview Canvas LOD semantic colors stable without hardcoded hex colors.
 */
export function computeDominantHsl(kind: ArtifactKind, seed: Uint8Array | string): DominantHsl {
  const sample = typeof seed === 'string' ? new TextEncoder().encode(seed) : seed.subarray(0, 256);
  let hash = 2166136261;
  for (let i = 0; i < kind.length; i++) {
    hash ^= kind.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  for (let i = 0; i < sample.byteLength; i++) {
    hash ^= sample[i]!;
    hash = Math.imul(hash, 16777619);
  }
  const u = hash >>> 0;
  const baseHue = KIND_HUE_BASE[kind] ?? 210;
  const hueOffset = (u % 48) - 24;
  const h = (baseHue + hueOffset + 360) % 360;
  const s = 26 + ((u >>> 8) % 30);
  const l = 34 + ((u >>> 16) % 20);
  return [h, s, l];
}

function sniffJpegDimensions(b: Uint8Array): { width: number; height: number } | undefined {
  if (b.byteLength < 4 || b[0] !== 0xff || b[1] !== 0xd8) return undefined;
  let i = 2;
  while (i + 3 < b.byteLength) {
    if (b[i] !== 0xff) break;
    while (i < b.byteLength && b[i] === 0xff) i += 1;
    if (i >= b.byteLength) break;
    const marker = b[i++]!;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) break;
    if (i + 1 >= b.byteLength) break;
    const segLen = (b[i]! << 8) | b[i + 1]!;
    if (segLen < 2 || i + segLen > b.byteLength) break;
    const isSof =
      marker === 0xc0 ||
      marker === 0xc1 ||
      marker === 0xc2 ||
      marker === 0xc3 ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segLen >= 7 && i + 7 <= b.byteLength) {
      const height = (b[i + 3]! << 8) | b[i + 4]!;
      const width = (b[i + 5]! << 8) | b[i + 6]!;
      if (width > 0 && height > 0) return { width, height };
      return undefined;
    }
    i += segLen;
  }
  return undefined;
}

function sniffWebpDimensions(b: Uint8Array): { width: number; height: number } | undefined {
  if (b.byteLength < 16 || ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 4) !== 'WEBP') return undefined;
  const chunk = ascii(b, 12, 4);
  if (chunk === 'VP8 ' && b.byteLength >= 30) {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return undefined;
    const width = (b[26]! | (b[27]! << 8)) & 0x3fff;
    const height = (b[28]! | (b[29]! << 8)) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : undefined;
  }
  if (chunk === 'VP8L' && b.byteLength >= 25) {
    if (b[20] !== 0x2f) return undefined;
    const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return width > 0 && height > 0 ? { width, height } : undefined;
  }
  if (chunk === 'VP8X' && b.byteLength >= 30) {
    const width = (b[24]! | (b[25]! << 8) | (b[26]! << 16)) + 1;
    const height = (b[27]! | (b[28]! << 8) | (b[29]! << 16)) + 1;
    return width > 0 && height > 0 ? { width, height } : undefined;
  }
  return undefined;
}

export function previewOf(kind: ArtifactKind, mime: string, b: Uint8Array): ArtifactPreview {
  const dominant_hsl = computeDominantHsl(kind, b);
  if (mime === 'image/png' && b.byteLength >= 24) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    return { width: v.getUint32(16), height: v.getUint32(20), dominant_hsl };
  }
  if (mime === 'image/gif' && b.byteLength >= 10) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    return { width: v.getUint16(6, true), height: v.getUint16(8, true), dominant_hsl };
  }
  if (mime === 'image/jpeg') {
    const dims = sniffJpegDimensions(b);
    return dims ? { ...dims, dominant_hsl } : { dominant_hsl };
  }
  if (mime === 'image/webp') {
    const dims = sniffWebpDimensions(b);
    return dims ? { ...dims, dominant_hsl } : { dominant_hsl };
  }
  if (kind === 'markdown' || kind === 'document' || kind === 'table') {
    const text = new TextDecoder().decode(b);
    if (kind === 'table') return { row_count: Math.max(0, text.split(/\r?\n/).filter((l) => l.trim()).length - 1), excerpt: clip(text, EXCERPT_CHARS), dominant_hsl };
    return { excerpt: clip(text, EXCERPT_CHARS), dominant_hsl };
  }
  return { dominant_hsl };
}
