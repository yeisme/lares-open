import { researchActions,executeResearchAction } from '../research/actions.js';
import { canonicalJson } from '../../../packages/contracts/src/social-workos.js';
import { decisionActions } from '../decisions/actions.js';
import { evaluateForOwner, assertDecisionWrite } from '../decisions/routes.js';
import { videoAction } from '../media/video-decisions/routes.js';
import { getVideoPlan } from '../media/video-decisions/pipeline.js';
import { resolveExtensionFlagsFromEnv } from '../extensions/capability-gate.js';
import { createHash } from 'node:crypto';
import { openSync, readSync, closeSync, statSync, realpathSync } from 'node:fs';
import { basename, normalize, relative, resolve } from 'node:path';
import { isSensitivePath } from './sensitive-path.js';
export { isSensitivePath };
import { which } from 'bun';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { fleetFor } from '../fleet/service.js';
import { assetHubFor, mcpClientFor } from '../http/server.js';
import { mediaServiceFor, validateReferenceUris } from '../media/index.js';
import { memoryFor } from '../memory/memory-service.js';
import { routinesFor } from '../routines/service.js';
import { isLeafDelegationThread, projectSwarmSituationalBrief } from '../teams/situational-brief.js';
import { AgentPlanToolInputSchema } from '../../../packages/contracts/src/agent-plan.js';
import type { LlmToolDefinition, ToolExecutionResult } from '../steward/llm.js';
import { YEISME_MCP_PRESET_IDS, inferMcpToolTier, type McpClientManager } from './mcp-client.js';

export type NativeToolTier = 0 | 1 | 2;

export interface NativeToolSpec {
  id: string;
  tier: NativeToolTier;
  description: string;
  parameters: Record<string, unknown>;
}

export interface NativeToolContext {
  control: ControlPlane;
  owner: string;
  botRef: string;
  threadKey: string;
  incognito?: boolean;
  isLeafDelegation?: boolean;
  canReadMemory?: boolean;
  allowedAssetUris?: readonly string[];
  workspaceRoot?: string;
  mcpClient?: McpClientManager;
  requestTier2Approval?: (input: {
    toolId: string;
    summary: string;
    payloadDigest: string;
    targetOwner?: string;
  }) => { approvalRef: string; runRef: string; intentRef: string };
}

export const MAX_FS_READ_SAFE_BYTES = 16 * 1024;

const researchNativeIds: Record<string, string> = {
  'research.batch_ingest': 'research_batch_ingest',
  'research.opportunity_matrix': 'opportunity_matrix_rank',
  'watch.list': 'watch_list',
  'watch.create': 'watch_create',
  'watch.check': 'watch_check_now',
  'venture.launch': 'venture_launch',
};
const readTools = [
  ['web_fetch', 'url', 'Read a public page and extract its text.'],
  ['github_repo_inspect', 'url', 'Inspect repository metadata, README and release.'],
  ['web_search', 'query', 'Search using the configured search provider.'],
] as const;
export const NATIVE_AGENT_TOOLS: readonly NativeToolSpec[] = [
  ...readTools.map(([id, field, description]) => ({
    id,
    tier: 0 as const,
    description,
    parameters: { type: 'object', properties: { [field]: { type: 'string' } }, required: [field] },
  })),
  ...researchActions.filter((d) => researchNativeIds[d.action]).map((d) => ({
    id: researchNativeIds[d.action]!,
    tier: (d.action === 'venture.launch' ? 2 : d.mutating ? 1 : 0) as NativeToolTier,
    description: d.title,
    parameters: {
      ...d.schema,
      properties: {
        ...d.schema.properties,
        idempotency_key: { type: 'string' },
        ...(d.action === 'venture.launch' && { intent_digest: { type: 'string' } }),
      },
    },
  })),
  {
    id: 'routine_create',
    tier: 1,
    description: 'Create an owner-scoped routine with a target, prompt and triggers.',
    parameters: {
      type: 'object',
      properties: {
        display_name: { type: 'string' },
        prompt: { type: 'string' },
        target: { type: 'object' },
        triggers: { type: 'array' },
        idempotency_key: { type: 'string' },
      },
      required: ['display_name', 'prompt', 'target', 'triggers'],
    },
  },
  ...decisionActions.filter(d => ['decision.evaluate','video.decision.analyze','video.decision.execute'].includes(d.action)).map(d => ({
    id: d.action.replaceAll('.', '_'), tier: (d.action.endsWith('.execute') ? 2 : 1) as NativeToolTier, description: d.title,
    parameters: { ...d.schema, properties: { ...d.schema.properties, idempotency_key: { type: 'string' } } },
  })),
  {
    id: 'agent_plan',
    tier: 1,
    description: 'Create, guide, propose, execute, and update an owner-scoped agent plan. Execution remains approval-gated unless full_auto is explicitly configured.',
    parameters: { type: 'object', properties: { action: { type: 'string', enum: ['enter', 'ask_decisions', 'propose', 'execute', 'update_step'] }, plan_ref: { type: 'string' }, thread_key: { type: 'string' }, title: { type: 'string' }, markdown: { type: 'string' }, steps: { type: 'array' }, decision: { type: 'object' }, step_id: { type: 'string' }, status: { type: 'string' }, evidence_summary: { type: 'string' }, mode: { type: 'string' }, execution_policy: { type: 'string' } }, required: ['action'], additionalProperties: false },
  },
  // ---- Tier 0 (read-only) ----
  {
    id: 'workspace_status',
    tier: 0,
    description: 'Read active goals, running runs, open todos, pending approvals, and inbox triage count.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    id: 'swarm_situational_brief',
    tier: 0,
    description:
      'Read an ACL-filtered, lock-redacted SwarmSituationalBrief digest of active goals, swarm teams & worker status lights, recent blackboard posts, pending human gates, shared lares://asset/... URIs, handoff proposals, and budget headroom (disabled in incognito and leaf DelegationPacket subagents).',
    parameters: {
      type: 'object',
      properties: {
        compact: { type: 'boolean', description: 'When true, returns a <=400 token ultra-compact digest.' },
        team_ref: { type: 'string', description: 'Optional team_ref to focus the situational brief.' },
      },
      additionalProperties: false,
    },
  },
  {
    id: 'todos_list',
    tier: 0,
    description: 'List personal todos filtered by optional status (open, doing, done, cancelled).',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'doing', 'done', 'cancelled'] },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    id: 'assets_summary',
    tier: 0,
    description: 'Summarize tracked personal assets across domains and active subscriptions.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    id: 'fleet_list_threads',
    tier: 0,
    description: 'List active Fleet worker threads across connected machines.',
    parameters: {
      type: 'object',
      properties: {
        machine: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    id: 'routines_list',
    tier: 0,
    description: 'List scheduled or event-driven routines and their current state.',
    parameters: {
      type: 'object',
      properties: {
        state: { type: 'string', enum: ['active', 'paused', 'disabled'] },
      },
      additionalProperties: false,
    },
  },
  {
    id: 'fs_read_safe',
    tier: 0,
    description: 'Safely read a local UTF-8 text file under the workspace root (max 16KB; blocks .ssh/, .env*, *.pem, *.key).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or workspace-scoped file path to read.' },
        max_bytes: { type: 'integer', minimum: 1, maximum: MAX_FS_READ_SAFE_BYTES },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    id: 'memory_search',
    tier: 0,
    description: 'Search owner core and episodic memories by keyword/relevance (blocked in incognito mode).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 300 },
        scope: { type: 'string', enum: ['all', 'user_core', 'bot_core', 'episodic'] },
        limit: { type: 'integer', minimum: 1, maximum: 20 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },

  // ---- Tier 1 (reversible) ----
  {
    id: 'memory_save',
    tier: 1,
    description: 'Save a persistent memory entry to user_core, bot_core, or episodic memory (blocked in incognito mode).',
    parameters: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['user_core', 'bot_core', 'episodic'] },
        title: { type: 'string', minLength: 1, maxLength: 160 },
        content: { type: 'string', minLength: 1, maxLength: 4000 },
        tags: { type: 'array', items: { type: 'string' }, maxItems: 12 },
      },
      required: ['content'],
      additionalProperties: false,
    },
  },
  {
    id: 'todo_create',
    tier: 1,
    description: 'Create a reversible personal todo item.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 200 },
        priority: { type: 'string', enum: ['p0', 'p1', 'p2', 'p3'] },
        due_at: { type: 'string', description: 'Optional ISO-8601 due timestamp.' },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    id: 'todo_complete',
    tier: 1,
    description: 'Mark an existing personal todo as done.',
    parameters: {
      type: 'object',
      properties: {
        todo_ref: { type: 'string', minLength: 1 },
      },
      required: ['todo_ref'],
      additionalProperties: false,
    },
  },
  {
    id: 'artifact_create',
    tier: 1,
    description: 'Create a Markdown or plain-text artifact in the workspace.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 160 },
        content: { type: 'string', minLength: 1 },
        mime: { type: 'string', enum: ['text/markdown', 'text/plain', 'application/json'] },
      },
      required: ['title', 'content'],
      additionalProperties: false,
    },
  },
  {
    id: 'chief_of_staff_plan',
    tier: 1,
    description: 'Generate a structured multi-step action plan grounded in current goals, todos, and pending approvals.',
    parameters: {
      type: 'object',
      properties: {
        objective: { type: 'string', minLength: 1, maxLength: 300 },
      },
      required: ['objective'],
      additionalProperties: false,
    },
  },
  {
    id: 'subscription_add',
    tier: 1,
    description: 'Track a new recurring subscription or renewal reminder in the Personal Asset Hub.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 120 },
        category: { type: 'string', enum: ['domain', 'ssl_cert', 'cloud_server', 'saas', 'api_key', 'other'] },
        provider: { type: 'string', minLength: 1, maxLength: 120 },
        expires_at: { type: 'string', description: 'ISO-8601 expiry timestamp.' },
        cost_amount: { type: 'number', minimum: 0 },
        currency: { type: 'string', minLength: 3, maxLength: 3 },
        billing_cycle: { type: 'string', enum: ['monthly', 'quarterly', 'yearly', 'one_time', 'custom'] },
      },
      required: ['name', 'category', 'provider', 'expires_at'],
      additionalProperties: false,
    },
  },

  // ---- Tier 2 (approval-gated) ----
  {
    id: 'fleet_dispatch_thread',
    tier: 2,
    description: 'Request Tier 2 approval before dispatching a new Fleet thread on a node.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 160 },
        runtime: { type: 'string' },
        prompt: { type: 'string', minLength: 1, maxLength: 1000 },
        machine_ref: { type: 'string' },
      },
      required: ['title', 'prompt'],
      additionalProperties: false,
    },
  },
  {
    id: 'steward_cleanup_proposal',
    tier: 2,
    description: 'Create a pending-approval cleanup proposal for stale assets or disk reclamation (never deletes directly).',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 160 },
        summary: { type: 'string', minLength: 1, maxLength: 300 },
        action_kind: {
          type: 'string',
          enum: ['delete_cache', 'archive_artifact', 'stop_idle_port', 'cancel_zombie_task', 'review_subscription', 'custom'],
        },
        affected_assets: { type: 'array', items: { type: 'string' }, minItems: 1 },
        irreversible_note: { type: 'string', minLength: 1, maxLength: 300 },
        risk_score: { type: 'integer', minimum: 0, maximum: 100 },
        estimated_reclaim_bytes: { type: 'integer', minimum: 0 },
      },
      required: ['title', 'affected_assets', 'irreversible_note'],
      additionalProperties: false,
    },
  },
  {
    id: 'office_send_message',
    tier: 2,
    description: 'Send an external IM or email message (gated by Tier 2 preview approval).',
    parameters: {
      type: 'object',
      properties: {
        recipient: { type: 'string', minLength: 1 },
        channel: { type: 'string' },
        body: { type: 'string', minLength: 1, maxLength: 2000 },
      },
      required: ['recipient', 'body'],
      additionalProperties: false,
    },
  },
  {
    id: 'calendar_invite',
    tier: 2,
    description: 'Send a cross-person calendar invitation (gated by Tier 2 preview approval).',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1 },
        attendees: { type: 'array', items: { type: 'string' }, minItems: 1 },
        start_at: { type: 'string' },
      },
      required: ['title', 'attendees'],
      additionalProperties: false,
    },
  },
  {
    id: 'document_writeback',
    tier: 2,
    description: 'Write back changes to an external office document (gated by Tier 2 preview approval).',
    parameters: {
      type: 'object',
      properties: {
        document_ref: { type: 'string', minLength: 1 },
        summary: { type: 'string', minLength: 1, maxLength: 500 },
      },
      required: ['document_ref', 'summary'],
      additionalProperties: false,
    },
  },
  {
    id: 'task_dag_status',
    tier: 0,
    description: 'Summarize pending task drafts, ready/doing/blocked/in_review tasks, and dependency blockers across owner todos.',
    parameters: {
      type: 'object',
      properties: {
        include_done: { type: 'boolean', description: 'Include recent completed tasks (default false).' },
      },
      additionalProperties: false,
    },
  },
  {
    id: 'draft_task',
    tier: 1,
    description: 'Propose a pending task draft (pending_confirm) with optional assignee bot, blocked_by DAG deps, worktree isolation, and acceptance criteria.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 200 },
        description: { type: 'string', minLength: 1, maxLength: 4000 },
        assignee_bot_ref: { type: 'string', description: 'Optional bot_ref to assign once confirmed.' },
        blocked_by: { type: 'array', items: { type: 'string' }, description: 'Optional upstream todo_refs blocking this task.' },
        use_worktree: { type: 'boolean', description: 'Run this task in an isolated git worktree branch when confirmed.' },
        acceptance_criteria: { type: 'string', maxLength: 1000 },
      },
      required: ['title', 'description'],
      additionalProperties: false,
    },
  },
  {
    id: 'task_comment',
    tier: 1,
    description: 'Post a progress or review comment onto an existing todo item.',
    parameters: {
      type: 'object',
      properties: {
        todo_ref: { type: 'string', minLength: 1 },
        body: { type: 'string', minLength: 1, maxLength: 2000 },
        resume_run: { type: 'boolean', description: 'Optional flag to request rework run on comment.' },
      },
      required: ['todo_ref', 'body'],
      additionalProperties: false,
    },
  },
  // ---- Yeisme Media & Toolchain Tools ----
  {
    id: 'yeisme_tools_status',
    tier: 0,
    description: 'Check connected Yeisme MCP servers (Eikona, Sonora, Scaena, Auctra, Anatomia, Unified) and local CLI availability.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    id: 'media_generate_image',
    tier: 2,
    description: 'Generate an image via Eikona (Tier 2 approval-gated or approved digest execution; rejects local filesystem paths).',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', minLength: 1, maxLength: 4000 },
        aspect_ratio: { type: 'string', enum: ['1:1', '16:9', '9:16'] },
        quality: { type: 'string', enum: ['low', 'medium', 'high', 'auto'] },
        mode: { type: 'string', enum: ['single', 'compare_3'] },
        model_ref: { type: 'string' },
        reference_uris: { type: 'array', items: { type: 'string' }, maxItems: 8 },
        confirmed: { type: 'boolean' },
        approval_digest: { type: 'string' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    id: 'media_generate_video',
    tier: 2,
    description: 'Generate a video (video_t2v or video_i2v) via Scaena or Aigora (Tier 2 approval-gated or approved digest execution).',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['video_t2v', 'video_i2v'] },
        prompt: { type: 'string', minLength: 1, maxLength: 4000 },
        route: { type: 'string', enum: ['aigora_gateway', 'scaena_shot'] },
        aspect_ratio: { type: 'string', enum: ['1:1', '16:9', '9:16'] },
        duration_s: { type: 'integer', enum: [5, 10, 15] },
        resolution: { type: 'string', enum: ['720p', '1080p'] },
        model_ref: { type: 'string' },
        reference_uris: { type: 'array', items: { type: 'string' }, maxItems: 8 },
        scaena_binding: { type: 'object' },
        confirmed: { type: 'boolean' },
        approval_digest: { type: 'string' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    id: 'media_generate_audio',
    tier: 2,
    description: 'Generate voiceover (audio_tts) or sound effects (audio_sfx) via Sonora (Tier 2 approval-gated or approved digest execution).',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['audio_tts', 'audio_sfx'] },
        prompt: { type: 'string', minLength: 1, maxLength: 4000 },
        voice_ref: { type: 'string', maxLength: 120 },
        audio_format: { type: 'string', enum: ['mp3', 'wav'] },
        quality: { type: 'string', enum: ['low', 'medium', 'high', 'auto'] },
        model_ref: { type: 'string' },
        reference_uris: { type: 'array', items: { type: 'string' }, maxItems: 8 },
        confirmed: { type: 'boolean' },
        approval_digest: { type: 'string' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
] as const;

export function toLlmToolDefinitions(): LlmToolDefinition[] {
  return NATIVE_AGENT_TOOLS.map((t) => ({
    type: 'function',
    function: {
      name: t.id,
      description: `[Tier ${t.tier}] ${t.description}`,
      parameters: t.parameters,
    },
  }));
}

export function parseMcpToolName(name: string): { serverRef: string; toolName: string } | null {
  if (!name.startsWith('mcp__')) return null;
  const rest = name.slice('mcp__'.length);
  const sep = rest.indexOf('__');
  if (sep <= 0 || sep >= rest.length - 2) return null;
  const serverRef = rest.slice(0, sep);
  const toolName = rest.slice(sep + 2);
  if (!serverRef || !toolName) return null;
  return { serverRef, toolName };
}

export function getCombinedToolsForOwner(
  ctx: Pick<NativeToolContext, 'control' | 'owner' | 'mcpClient'>,
): LlmToolDefinition[] {
  const base = toLlmToolDefinitions();
  const seen = new Set(base.map((t) => t.function.name));
  const mgr = ctx.mcpClient ?? mcpClientFor(ctx.control);
  for (const { server, tool } of mgr.listEnabledTools(ctx.owner)) {
    if (seen.has(tool.namespaced_name)) continue;
    seen.add(tool.namespaced_name);
    base.push({
      type: 'function',
      function: {
        name: tool.namespaced_name,
        description: `[Tier ${tool.tier}] [MCP:${server.server_ref}] ${tool.description || tool.name}`,
        parameters:
          tool.input_schema && Object.keys(tool.input_schema).length > 0
            ? tool.input_schema
            : { type: 'object', properties: {} },
      },
    });
  }
  return base;
}

export function getNativeToolSpec(name: string): NativeToolSpec | undefined {
  return NATIVE_AGENT_TOOLS.find((t) => t.id === name);
}

export function fsReadSafe(
  requestedPath: string,
  rootDir = process.cwd(),
  maxBytes = MAX_FS_READ_SAFE_BYTES,
): { ok: true; path: string; content: string; truncated: boolean; size_bytes: number } | { ok: false; code: 'blocked' | 'invalid_path' | 'not_found' | 'read_error'; error: string } {
  if (!requestedPath || typeof requestedPath !== 'string') {
    return { ok: false, code: 'invalid_path', error: 'path must be a non-empty string.' };
  }
  const rawCheck = isSensitivePath(requestedPath);
  if (rawCheck.blocked) {
    return { ok: false, code: 'blocked', error: rawCheck.reason! };
  }

  const rootReal = realpathSync(resolve(rootDir));
  const candidate = resolve(rootReal, requestedPath);
  const relCandidate = relative(rootReal, candidate);
  if (relCandidate.startsWith('..') || resolve(rootReal, relCandidate) !== candidate) {
    return { ok: false, code: 'blocked', error: 'Path traversal outside workspace root is blocked.' };
  }

  let realTarget: string;
  try {
    realTarget = realpathSync(candidate);
  } catch {
    return { ok: false, code: 'not_found', error: `File not found: ${requestedPath}` };
  }

  const realRel = relative(rootReal, realTarget);
  if (realRel.startsWith('..') || resolve(rootReal, realRel) !== realTarget) {
    return { ok: false, code: 'blocked', error: 'Symlink target outside workspace root is blocked.' };
  }

  const realCheck = isSensitivePath(realTarget);
  if (realCheck.blocked) {
    return { ok: false, code: 'blocked', error: realCheck.reason! };
  }

  try {
    const st = statSync(realTarget);
    if (!st.isFile()) {
      return { ok: false, code: 'invalid_path', error: 'Target path is not a regular file.' };
    }
    const limit = Math.max(1, Math.min(MAX_FS_READ_SAFE_BYTES, Math.floor(maxBytes)));
    const readLen = Math.min(st.size, limit);
    const buf = Buffer.alloc(readLen);
    const fd = openSync(realTarget, 'r');
    try {
      readSync(fd, buf, 0, readLen, 0);
    } finally {
      closeSync(fd);
    }
    return {
      ok: true,
      path: realRel || basename(realTarget),
      content: buf.toString('utf8'),
      truncated: st.size > limit,
      size_bytes: st.size,
    };
  } catch (err) {
    return { ok: false, code: 'read_error', error: err instanceof Error ? err.message : String(err) };
  }
}

function digestOf(text: string): string {
  return 'sha256:' + createHash('sha256').update(text).digest('hex').slice(0, 24);
}

function defaultTier2Gate(
  ctx: NativeToolContext,
  toolId: string,
  summary: string,
  targetOwner: string,
): { approval_ref: string; run_ref?: string; intent_ref: string; payload_digest: string } {
  const payloadDigest = digestOf(`${toolId}|${ctx.owner}|${ctx.botRef}|${summary}`);
  if (ctx.requestTier2Approval) {
    const gated = ctx.requestTier2Approval({ toolId, summary, payloadDigest, targetOwner });
    return {
      approval_ref: gated.approvalRef,
      run_ref: gated.runRef,
      intent_ref: gated.intentRef,
      payload_digest: payloadDigest,
    };
  }
  const intent = ctx.control.submitActionIntent(
    ctx.owner,
    {
      origin: 'pa_native_tool',
      effect: toolId,
      explicitness: 'explicit',
      target_owner: targetOwner,
      payload: {
        summary: summary.slice(0, 240),
      },
    },
    `native_t2_${toolId}_${crypto.randomUUID()}`,
  );
  return {
    approval_ref: intent.intent.resource_id,
    intent_ref: intent.intent.resource_id,
    payload_digest: intent.intent.payload_digest,
  };
}

async function executeTier2MediaTool(
  ctx: NativeToolContext,
  toolId: 'media_generate_image' | 'media_generate_video' | 'media_generate_audio',
  args: Record<string, unknown>,
  payload: Record<string, unknown>,
  summary: string,
  targetOwner: string,
): Promise<ToolExecutionResult> {
  if (ctx.control.store.deviceLocked.get(ctx.owner)) {
    return {
      status: 'blocked',
      content: JSON.stringify({
        error: 'device_locked',
        status: 423,
        message: 'Device is locked; unlock before starting media generation.',
      }),
      preview: 'blocked (device_locked)',
    };
  }
  try {
    validateReferenceUris(payload.reference_uris, ctx.control, ctx.owner);
  } catch (err) {
    const code = err instanceof ControlPlaneApiError ? err.code : 'invalid_reference_uri';
    return {
      status: 'error',
      content: JSON.stringify({ error: code, message: err instanceof Error ? err.message : String(err) }),
    };
  }

  const expectedDigest = digestOf(`${toolId}|${ctx.owner}|${ctx.botRef}|${summary}`);
  const approvalDigest = typeof args.approval_digest === 'string' ? args.approval_digest.trim() : '';
  const hasApprovedRecord =
    approvalDigest.length > 0 &&
    [...(ctx.control.store.actionIntents?.values() ?? [])].some(
      (intent) => intent.owner_ref === ctx.owner && intent.status === 'approved' && intent.payload_digest === approvalDigest,
    );

  if (args.confirmed === true && approvalDigest.length > 0 && (approvalDigest === expectedDigest || hasApprovedRecord)) {
    try {
      const res = await mediaServiceFor(ctx.control).submitJob(
        ctx.owner,
        `native_${toolId}_${crypto.randomUUID()}`,
        { ...payload, confirmed: true, bot_ref: ctx.botRef },
      );
      const job = res.job as { job_ref?: string; status?: string } | undefined;
      return {
        status: 'ok',
        content: JSON.stringify(res),
        preview: `${toolId} ${job?.job_ref ?? ''} (${job?.status ?? 'ok'})`,
      };
    } catch (err) {
      return {
        status: 'error',
        content: JSON.stringify({
          error: err instanceof ControlPlaneApiError ? err.code : 'media_generation_failed',
          message: err instanceof Error ? err.message : String(err),
        }),
      };
    }
  }

  const gated = defaultTier2Gate(ctx, toolId, summary, targetOwner);
  return {
    status: 'approval_required',
    content: JSON.stringify({
      approval_required: true,
      tier: 2,
      tool: toolId,
      ...gated,
      media_intent: payload,
      message: `${toolId} requires Tier 2 owner approval before starting media generation.`,
    }),
    preview: `approval required (${gated.approval_ref})`,
  };
}

export async function executeNativeTool(
  ctx: NativeToolContext,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolExecutionResult> {
  if (name.startsWith('mcp__')) {
    const parsed = parseMcpToolName(name);
    if (!parsed) {
      return {
        status: 'error',
        content: JSON.stringify({ error: 'invalid_mcp_tool', message: `Malformed MCP tool name: ${name}` }),
      };
    }
    const mgr = ctx.mcpClient ?? mcpClientFor(ctx.control);
    const server = mgr.getRawServer(ctx.owner, parsed.serverRef);
    if (!server) {
      return {
        status: 'error',
        content: JSON.stringify({
          error: 'mcp_server_not_found',
          message: `MCP server "${parsed.serverRef}" is not configured for owner ${ctx.owner}.`,
        }),
      };
    }
    if (!server.enabled) {
      return {
        status: 'error',
        content: JSON.stringify({
          error: 'mcp_server_disabled',
          message: `MCP server "${parsed.serverRef}" is currently disabled.`,
        }),
      };
    }
    const toolSpec = server.tools.find((t) => t.name === parsed.toolName);
    const tier = toolSpec?.tier ?? inferMcpToolTier(parsed.toolName, toolSpec?.description ?? '', server.require_approval);
    const requireApproval = tier === 2 || server.require_approval || toolSpec?.require_approval === true;
    if (requireApproval) {
      const argPreview = JSON.stringify(args ?? {}).slice(0, 120);
      const gated = defaultTier2Gate(
        ctx,
        name,
        `MCP ${parsed.serverRef}.${parsed.toolName}(${argPreview})`,
        `mcp.${parsed.serverRef}`,
      );
      return {
        status: 'approval_required',
        content: JSON.stringify({
          approval_required: true,
          tier: 2,
          tool: name,
          server_ref: parsed.serverRef,
          tool_name: parsed.toolName,
          ...gated,
          message: `External MCP tool ${name} is Tier 2 approval-gated; waiting for owner confirmation.`,
        }),
        preview: `approval required (${gated.approval_ref})`,
      };
    }

    const res = await mgr.callTool(ctx.owner, parsed.serverRef, parsed.toolName, args ?? {});
    if (!res.ok || res.isError) {
      return {
        status: 'error',
        content: JSON.stringify({
          error: 'mcp_tool_failed',
          message: res.error ?? (res.text || 'MCP tool invocation failed.'),
          content: res.content,
        }),
        preview: `mcp ${parsed.serverRef}/${parsed.toolName} error`,
      };
    }
    return {
      status: 'ok',
      content: res.text || JSON.stringify(res.structuredContent ?? res.content),
      preview: `mcp ${parsed.serverRef}/${parsed.toolName} ok`,
    };
  }

  const spec = getNativeToolSpec(name);
  if (!spec) {
    return {
      status: 'error',
      content: JSON.stringify({ error: 'unknown_tool', message: `Unknown native tool: ${name}` }),
    };
  }

  if (name.startsWith('media_generate_') && !resolveExtensionFlagsFromEnv().vertical_media) {
    return { status: 'blocked', content: JSON.stringify({ error: 'extension_disabled', extension: 'vertical_media', status: 501 }) };
  }

  const researchAction = Object.keys(researchNativeIds).find((action) => researchNativeIds[action] === name);
  if (researchAction || name === 'routine_create' || readTools.some(([id]) => id === name)) {
    try {
      const { idempotency_key, intent_digest, ...params } = args;
      if (spec.tier) assertDecisionWrite(ctx.control, ctx.owner);
      const key = typeof idempotency_key === 'string'
        ? idempotency_key
        : digestOf(canonicalJson([ctx.owner, ctx.botRef, ctx.threadKey, name, params]));
      let value: unknown;
      if (name === 'web_fetch' || name === 'github_repo_inspect' || name === 'web_search') {
        const fetchers = await import('../research/fetcher.js');
        value = name === 'web_fetch'
          ? await fetchers.webFetchSafe(String(args.url))
          : name === 'github_repo_inspect'
          ? await fetchers.githubRepoInspect(String(args.url))
          : await fetchers.webSearchOptional(String(args.query ?? ''));
      } else if (name === 'routine_create') {
        value = routinesFor(ctx.control).createIdempotent(ctx.owner, params, key);
      } else {
        if (name === 'opportunity_matrix_rank') {
          params.incognito = ctx.incognito || ctx.canReadMemory === false || params.incognito === true;
          params.bot_ref = ctx.botRef;
        }
        if (name === 'venture_launch') {
          const { previewVenture } = await import('../ventures/launcher.js');
          const preview = previewVenture(ctx.control, ctx.owner, params);
          const binding = digestOf(canonicalJson([ctx.botRef, ctx.threadKey, preview.approval_digest, key]));
          const summary = 'Launch ' + preview.candidate_title.slice(0, 50) + ' (' + binding + ')';
          const intents = [...ctx.control.store.actionIntents.values()].filter((i) =>
            i.owner_ref === ctx.owner &&
            i.effect === name && i.risk_tier === 2 && i.preview_title === summary && i.approval_expires_at &&
            Date.parse(i.approval_expires_at) > Date.now()
          );
          if (
            params.confirmed !== true ||
            !intents.some((i) => i.status === 'succeeded' && i.approved_at && i.payload_digest === intent_digest)
          ) {
            const pending = intents.find((i) => i.status === 'awaiting_approval');
            const gate = pending
              ? { intent_ref: pending.resource_id, payload_digest: pending.payload_digest }
              : defaultTier2Gate(ctx, name, summary, 'venture.launch');
            return {
              status: 'approval_required',
              content: JSON.stringify({ tier: 2, approval_required: true, ...gate, idempotency_key: key }),
            };
          }
        }
        value = await executeResearchAction(ctx.control, ctx.owner, researchAction!, params, key);
      }
      return { status: 'ok', content: JSON.stringify(value) };
    } catch (err) {
      const e = err instanceof ControlPlaneApiError
        ? err
        : new ControlPlaneApiError(500, 'native_tool_failed', 'The operation could not be completed.');
      return {
        status: [403, 423].includes(e.status) ? 'blocked' : 'error',
        content: JSON.stringify({ status: e.status, error: e.code, message: e.message }),
      };
    }
  }
  if (['decision_evaluate', 'video_decision_analyze', 'video_decision_execute'].includes(name)) {
    try {
      if (name.startsWith('video_') && !resolveExtensionFlagsFromEnv().vertical_media) {
        throw new ControlPlaneApiError(501, 'extension_disabled', 'Video decisions are disabled.');
      }
      assertDecisionWrite(ctx.control, ctx.owner);
      const { idempotency_key, approval_digest, ...params } = args;
      const key = typeof idempotency_key === 'string'
        ? idempotency_key
        : digestOf(canonicalJson([ctx.owner, ctx.threadKey, name, params]));
      if (name === 'video_decision_execute') {
        const plan = getVideoPlan(ctx.control, ctx.owner, String(params.plan_ref));
        const { confirmed, ...effect } = params;
        const binding = digestOf(canonicalJson([ctx.botRef, plan.version, effect]));
        const summary = 'Apply ' + plan.plan_ref + ' to ' + String(params.target) + ' (' + binding + ')';
        const intents = [...ctx.control.store.actionIntents.values()].filter((i) =>
          i.owner_ref === ctx.owner && i.effect === name && i.preview_title === summary &&
          (!i.approval_expires_at || Date.parse(i.approval_expires_at) > Date.now())
        );
        const approved = intents.some((i) =>
          i.approved_at && i.status === 'succeeded' && i.payload_digest === approval_digest
        );
        if (!approved || confirmed !== true) {
          const pending = intents.find((i) => i.status === 'awaiting_approval');
          const gate = pending
            ? {
              approval_ref: pending.resource_id,
              intent_ref: pending.resource_id,
              payload_digest: pending.payload_digest,
            }
            : defaultTier2Gate(ctx, name, summary, 'video.edit');
          return {
            status: 'approval_required',
            content: JSON.stringify({ approval_required: true, tier: 2, ...gate }),
          };
        }
      }
      const value = name === 'decision_evaluate'
        ? await evaluateForOwner(ctx.control, ctx.owner, { ...params, bot_ref: ctx.botRef }, key)
        : await videoAction(ctx.control, ctx.owner, name === 'video_decision_analyze' ? 'analyze' : 'execute', {
          ...params,
          bot_ref: ctx.botRef,
        }, key);
      return { status: 'ok', content: JSON.stringify(value) };
    } catch (err) {
      const e = err instanceof ControlPlaneApiError
        ? err
        : new ControlPlaneApiError(500, 'decision_failed', 'Decision operation failed.');
      return {
        status: [403, 423, 501].includes(e.status) ? 'blocked' : 'error',
        content: JSON.stringify({ status: e.status, error: e.code, message: e.message }),
      };
    }
  }
  if (name === 'agent_plan') {
    if (ctx.control.store.deviceLocked.get(ctx.owner)) return { status: 'blocked', content: JSON.stringify({ error: 'device_locked', status: 423, message: 'Device is locked; agent_plan is unavailable.' }), preview: 'blocked (device_locked)' };
    const input = AgentPlanToolInputSchema.parse(args);
    try {
      if (input.action === 'enter') {
        const plan = await ctx.control.plans.create(ctx.owner, { thread_key: input.thread_key ?? ctx.threadKey, owner_ref: ctx.owner, title: input.title ?? 'Agent plan', mode: input.mode ?? 'autonomous', execution_policy: input.execution_policy ?? 'approve_then_auto', cli_adapter: { runtime_ref: 'rt_pa_native', kind: 'pa_native', plan_support: 'native' }, markdown: input.markdown ?? 'Plan', decisions: input.decision ? [input.decision] : [], steps: input.steps ?? [] });
        return { status: 'ok', content: JSON.stringify({ plan }), preview: 'agent_plan enter ' + plan.plan_ref };
      }
      if (!input.plan_ref) return { status: 'error', content: JSON.stringify({ error: 'missing_argument', message: 'plan_ref is required for this action.' }) };
      if (input.action === 'ask_decisions') { const plan = await ctx.control.plans.askDecisions(ctx.owner, input.plan_ref, input.decision ? [input.decision] : []); return { status: 'ok', content: JSON.stringify({ plan_ref: plan.plan_ref, status: plan.status, decisions: plan.decisions }), preview: 'agent_plan decisions ' + plan.plan_ref }; }
      if (input.action === 'propose') { const plan = await ctx.control.plans.propose(ctx.owner, input.plan_ref, input); return { status: 'ok', content: JSON.stringify({ plan }), preview: 'agent_plan propose ' + plan.status }; }
      if (input.action === 'execute') { const plan = await ctx.control.plans.execute(ctx.owner, input.plan_ref); return { status: 'ok', content: JSON.stringify({ plan, ...(plan.status === 'proposed' || plan.status === 'drafting' ? { error: 'awaiting_approval' } : {}) }), preview: 'agent_plan execute ' + plan.status }; }
      if (!input.step_id || !input.status) return { status: 'error', content: JSON.stringify({ error: 'missing_argument', message: 'step_id and status are required.' }) };
      const plan = await ctx.control.plans.updateStep(ctx.owner, input.plan_ref, input.step_id, input.status, input.evidence_summary);
      return { status: 'ok', content: JSON.stringify({ plan }), preview: 'agent_plan step ' + input.step_id + '=' + input.status };
    } catch (err) { return { status: 'error', content: JSON.stringify({ error: err instanceof ControlPlaneApiError ? err.code : 'agent_plan_failed', message: err instanceof Error ? err.message : String(err) }) }; }
  }

  switch (name) {
    // ---- Tier 0 ----
    case 'workspace_status': {
      const goals = [...ctx.control.store.goals.values()].filter(
        (g) => g.owner_ref === ctx.owner && g.status !== 'completed' && g.status !== 'cancelled',
      );
      const runs = [...ctx.control.store.runs.values()].filter((r) => r.owner_ref === ctx.owner);
      const activeRuns = runs.filter((r) => ['accepted', 'running', 'waiting_approval'].includes(r.status));
      const openTodos = ctx.control.todos.list(ctx.owner).filter((t) => t.status === 'open' || t.status === 'doing');
      const pendingApprovals = [...ctx.control.store.approvals.values()].filter(
        (a) => a.owner_ref === ctx.owner && a.status === 'pending',
      );
      const needsYou = ctx.control.listInboxTriage(ctx.owner).filter((i) => i.needs_you).length;
      const payload = {
        active_goals: goals.length,
        active_runs: activeRuns.length,
        open_todos: openTodos.length,
        pending_approvals: pendingApprovals.length,
        inbox_needs_you: needsYou,
        top_todos: openTodos.slice(0, 5).map((t) => ({ todo_ref: t.todo_ref, title: t.title, status: t.status })),
      };
      return {
        status: 'ok',
        content: JSON.stringify(payload),
        preview: `goals=${goals.length} runs=${activeRuns.length} todos=${openTodos.length} approvals=${pendingApprovals.length}`,
      };
    }

    case 'swarm_situational_brief': {
      if (ctx.incognito === true) {
        return {
          status: 'blocked',
          content: JSON.stringify({
            error: 'incognito_blocked',
            message: 'swarm_situational_brief is disabled in incognito mode.',
          }),
          preview: 'blocked (incognito)',
        };
      }
      if (ctx.isLeafDelegation === true || isLeafDelegationThread(ctx.control, ctx.threadKey)) {
        return {
          status: 'blocked',
          content: JSON.stringify({
            error: 'leaf_delegation_isolated',
            message: 'swarm_situational_brief is disabled for leaf DelegationPacket subagents.',
          }),
          preview: 'blocked (leaf_delegation)',
        };
      }
      const compact = args.compact === true;
      const teamRef = typeof args.team_ref === 'string' && args.team_ref.trim() ? args.team_ref.trim() : undefined;
      const brief = projectSwarmSituationalBrief(ctx.control, ctx.owner, {
        compact,
        teamRef,
        viewerBotRef: ctx.botRef,
        canReadMemory: ctx.canReadMemory,
        allowedAssetUris: ctx.allowedAssetUris,
      });
      return {
        status: 'ok',
        content: JSON.stringify(brief),
        preview: `teams=${brief.active_teams.length} gates=${brief.pending_human_gates.total} est_tokens=${brief.estimated_tokens}`,
      };
    }

    case 'todos_list': {
      const statusFilter = typeof args.status === 'string' ? args.status : undefined;
      const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.max(1, Math.min(50, Math.floor(args.limit))) : 20;
      const all = ctx.control.todos.list(ctx.owner, statusFilter ? { status: statusFilter } : undefined);
      const items = all.slice(0, limit).map((t) => ({
        todo_ref: t.todo_ref,
        title: t.title,
        status: t.status,
        priority: t.priority,
        due_at: t.due_at ?? null,
      }));
      return {
        status: 'ok',
        content: JSON.stringify({ total: all.length, items }),
        preview: `${items.length}/${all.length} todos`,
      };
    }

    case 'assets_summary': {
      const hub = assetHubFor(ctx.control);
      const summary = hub.registry.getSummary(ctx.owner);
      const subs = hub.subscriptions.list(ctx.owner, { limit: 20, offset: 0 });
      const payload = {
        total_assets: summary.total_assets,
        by_health: summary.by_health,
        subscriptions_total: subs.total,
        subscriptions: subs.items.slice(0, 10).map((s) => ({
          subscription_ref: s.subscription_ref,
          name: s.name,
          category: s.category,
          status: s.status,
          expires_at: s.expires_at,
        })),
      };
      return {
        status: 'ok',
        content: JSON.stringify(payload),
        preview: `assets=${summary.total_assets} subscriptions=${subs.total}`,
      };
    }

    case 'fleet_list_threads': {
      const machine = typeof args.machine === 'string' ? args.machine : undefined;
      const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.max(1, Math.min(50, Math.floor(args.limit))) : 20;
      const threads = fleetFor(ctx.control).threadList(ctx.owner, machine ? { machine } : {});
      const items = threads.slice(0, limit).map((t) => ({
        thread_ref: t.thread_ref,
        machine_ref: t.machine_ref,
        title: t.title,
        runtime: t.runtime,
        status: t.status,
        bot_ref: t.bot_ref ?? null,
      }));
      return {
        status: 'ok',
        content: JSON.stringify({ total: threads.length, items }),
        preview: `${items.length}/${threads.length} fleet threads`,
      };
    }

    case 'routines_list': {
      const state = typeof args.state === 'string' ? args.state : undefined;
      const listed = routinesFor(ctx.control).list(ctx.owner, state ? { state } : {});
      const items = listed.items.slice(0, 20).map((r) => ({
        routine_ref: r.routine_ref,
        title: r.display_name,
        state: r.state,
        next_fire_at: r.next_fire_at ?? null,
      }));
      return {
        status: 'ok',
        content: JSON.stringify({ total: listed.total, items }),
        preview: `${items.length}/${listed.total} routines`,
      };
    }

    case 'fs_read_safe': {
      const filePath = typeof args.path === 'string' ? args.path : '';
      const maxBytes = typeof args.max_bytes === 'number' ? args.max_bytes : MAX_FS_READ_SAFE_BYTES;
      const readRes = fsReadSafe(filePath, ctx.workspaceRoot ?? process.cwd(), maxBytes);
      if (!readRes.ok) {
        return {
          status: readRes.code === 'blocked' ? 'blocked' : 'error',
          content: JSON.stringify({ error: readRes.code, message: readRes.error }),
          preview: `${readRes.code}: ${readRes.error}`,
        };
      }
      return {
        status: 'ok',
        content: JSON.stringify(readRes),
        preview: `read ${readRes.path} (${readRes.size_bytes}B${readRes.truncated ? ', truncated' : ''})`,
      };
    }

    case 'memory_search': {
      if (ctx.incognito === true) {
        return {
          status: 'blocked',
          content: JSON.stringify({
            error: 'incognito_blocked',
            message: '无痕模式已开启（incognito）：禁止检索或读取持久记忆。',
          }),
          preview: 'blocked (incognito)',
        };
      }
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) {
        return { status: 'error', content: JSON.stringify({ error: 'invalid_argument', message: 'query is required.' }) };
      }
      const scope =
        args.scope === 'user_core' || args.scope === 'bot_core' || args.scope === 'episodic' || args.scope === 'all'
          ? args.scope
          : 'all';
      const limit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(20, Math.floor(args.limit)))
          : 8;
      const items = memoryFor(ctx.control)
        .searchForTool(ctx.owner, query, { botRef: ctx.botRef, scope, limit })
        .map((e) => ({
          entry_ref: e.entry_ref,
          scope_kind: e.scope_kind,
          bot_ref: e.bot_ref,
          title: e.title,
          content: e.content,
          tags: e.tags,
          updated_at: e.updated_at,
        }));
      return {
        status: 'ok',
        content: JSON.stringify({ total: items.length, items }),
        preview: `${items.length} memory hits`,
      };
    }

    // ---- Tier 1 ----
    case 'memory_save': {
      if (ctx.incognito === true) {
        return {
          status: 'blocked',
          content: JSON.stringify({
            error: 'incognito_blocked',
            message: '无痕模式已开启（incognito）：禁止写入或保存持久记忆。',
          }),
          preview: 'blocked (incognito)',
        };
      }
      const content = typeof args.content === 'string' ? args.content.trim() : '';
      if (!content) {
        return { status: 'error', content: JSON.stringify({ error: 'invalid_argument', message: 'content is required.' }) };
      }
      const scope =
        args.scope === 'user_core' || args.scope === 'bot_core' || args.scope === 'episodic'
          ? args.scope
          : 'episodic';
      const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined;
      const tags = Array.isArray(args.tags) ? args.tags.filter((t): t is string => typeof t === 'string') : undefined;
      const entry = memoryFor(ctx.control).createEntry(ctx.owner, {
        scope_kind: scope,
        bot_ref: scope === 'user_core' ? null : ctx.botRef,
        title,
        content,
        tags,
        source_ref: ctx.threadKey,
      });
      return {
        status: 'ok',
        content: JSON.stringify({
          entry_ref: entry.entry_ref,
          scope_kind: entry.scope_kind,
          bot_ref: entry.bot_ref,
          title: entry.title,
          revision: entry.revision,
        }),
        preview: `saved ${entry.scope_kind} ${entry.entry_ref}`,
      };
    }

    case 'todo_create': {
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      if (!title) {
        return { status: 'error', content: JSON.stringify({ error: 'invalid_argument', message: 'title is required.' }) };
      }
      const priority =
        args.priority === 'p0' || args.priority === 'p1' || args.priority === 'p2' || args.priority === 'p3'
          ? args.priority
          : undefined;
      const dueAt = typeof args.due_at === 'string' && args.due_at.trim() ? args.due_at.trim() : undefined;
      const res = ctx.control.todos.create(
        ctx.owner,
        {
          title,
          source: 'bot',
          assignee: { kind: 'bot', ref: ctx.botRef },
          ...(priority ? { priority } : {}),
          ...(dueAt ? { due_at: dueAt } : {}),
        },
        `native_todo_${crypto.randomUUID()}`,
      );
      return {
        status: 'ok',
        content: JSON.stringify({ todo_ref: res.todo.todo_ref, title: res.todo.title, status: res.todo.status }),
        preview: `created todo ${res.todo.todo_ref}`,
      };
    }

    case 'todo_complete': {
      const todoRef = typeof args.todo_ref === 'string' ? args.todo_ref.trim() : '';
      if (!todoRef) {
        return { status: 'error', content: JSON.stringify({ error: 'invalid_argument', message: 'todo_ref is required.' }) };
      }
      const updated = ctx.control.todos.act(ctx.owner, todoRef, 'done');
      return {
        status: 'ok',
        content: JSON.stringify({ todo_ref: updated.todo_ref, title: updated.title, status: updated.status }),
        preview: `completed todo ${updated.todo_ref}`,
      };
    }

    case 'artifact_create': {
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      const content = typeof args.content === 'string' ? args.content : '';
      const mime =
        args.mime === 'text/markdown' || args.mime === 'text/plain' || args.mime === 'application/json'
          ? args.mime
          : 'text/markdown';
      if (!title || !content) {
        return { status: 'error', content: JSON.stringify({ error: 'invalid_argument', message: 'title and content are required.' }) };
      }
      const uploaded = ctx.control.uploadArtifact(
        ctx.owner,
        { bytes: new TextEncoder().encode(content), mime, title },
        `native_art_${crypto.randomUUID()}`,
      );
      return {
        status: 'ok',
        content: JSON.stringify({
          artifact_ref: uploaded.artifact.artifact_ref,
          title: uploaded.artifact.title,
          mime: uploaded.artifact.mime,
          size_bytes: uploaded.artifact.size_bytes,
        }),
        preview: `created artifact ${uploaded.artifact.artifact_ref}`,
      };
    }

    case 'chief_of_staff_plan': {
      const objective = typeof args.objective === 'string' ? args.objective.trim() : '';
      if (!objective) {
        return { status: 'error', content: JSON.stringify({ error: 'invalid_argument', message: 'objective is required.' }) };
      }
      const openTodos = ctx.control.todos.list(ctx.owner).filter((t) => t.status === 'open' || t.status === 'doing');
      const pendingApprovals = [...ctx.control.store.approvals.values()].filter(
        (a) => a.owner_ref === ctx.owner && a.status === 'pending',
      );
      const plan = {
        objective,
        steps: [
          { step: 1, tier: 0, action: `Inspect workspace context (${openTodos.length} open todos, ${pendingApprovals.length} pending approvals)` },
          { step: 2, tier: 1, action: `Break "${objective}" into reversible todos and draft artifact` },
          { step: 3, tier: 2, action: 'Gate any external dispatch, cleanup, or outbound message behind owner approval' },
        ],
      };
      return {
        status: 'ok',
        content: JSON.stringify(plan),
        preview: `planned 3 steps for "${objective.slice(0, 60)}"`,
      };
    }

    case 'subscription_add': {
      const hub = assetHubFor(ctx.control);
      const nameVal = typeof args.name === 'string' ? args.name.trim() : '';
      const category = typeof args.category === 'string' ? args.category.trim() : 'saas';
      const provider = typeof args.provider === 'string' ? args.provider.trim() : '';
      const expiresAt = typeof args.expires_at === 'string' ? args.expires_at.trim() : '';
      if (!nameVal || !provider || !expiresAt) {
        return {
          status: 'error',
          content: JSON.stringify({ error: 'invalid_argument', message: 'name, provider, and expires_at are required.' }),
        };
      }
      const costAmount =
        typeof args.cost_amount === 'number' && Number.isFinite(args.cost_amount)
          ? args.cost_amount
          : typeof args.cost_minor === 'number' && Number.isFinite(args.cost_minor)
            ? args.cost_minor / 100
            : 0;
      const currency = typeof args.currency === 'string' && args.currency.trim() ? args.currency.trim().toUpperCase() : 'USD';
      const billingCycle =
        args.billing_cycle === 'monthly' ||
        args.billing_cycle === 'quarterly' ||
        args.billing_cycle === 'yearly' ||
        args.billing_cycle === 'one_time' ||
        args.billing_cycle === 'custom'
          ? args.billing_cycle
          : 'monthly';
      const item = hub.subscriptions.create(ctx.owner, {
        name: nameVal,
        category,
        provider,
        expires_at: expiresAt,
        cost_amount: costAmount,
        currency,
        billing_cycle: billingCycle,
      });
      return {
        status: 'ok',
        content: JSON.stringify({
          subscription_ref: item.subscription_ref,
          name: item.name,
          status: item.status,
          expires_at: item.expires_at,
        }),
        preview: `added subscription ${item.subscription_ref}`,
      };
    }

    // ---- Tier 2 (approval-gated) ----
    case 'fleet_dispatch_thread': {
      const title = typeof args.title === 'string' ? args.title.trim() : 'Fleet task';
      const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
      if (!prompt) {
        return { status: 'error', content: JSON.stringify({ error: 'invalid_argument', message: 'prompt is required.' }) };
      }
      const gated = defaultTier2Gate(ctx, 'fleet_dispatch_thread', `Dispatch fleet thread "${title}": ${prompt.slice(0, 120)}`, 'fleet.node');
      return {
        status: 'approval_required',
        content: JSON.stringify({
          approval_required: true,
          tier: 2,
          tool: 'fleet_dispatch_thread',
          ...gated,
          message: 'Fleet dispatch is Tier 2 approval-gated; waiting for owner confirmation.',
        }),
        preview: `approval required (${gated.approval_ref})`,
      };
    }

    case 'steward_cleanup_proposal': {
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      const rawAffected = Array.isArray(args.affected_assets) ? args.affected_assets : [];
      const affected = rawAffected
        .map((item) => {
          if (typeof item === 'string' && item.trim()) {
            const ref = item.trim();
            return { asset_ref: ref, display_name: ref, domain: 'artifact_knowledge' as const };
          }
          if (item && typeof item === 'object') {
            const o = item as Record<string, unknown>;
            const ref = typeof o.asset_ref === 'string' ? o.asset_ref.trim() : '';
            if (!ref) return null;
            return {
              asset_ref: ref,
              display_name: typeof o.display_name === 'string' && o.display_name.trim() ? o.display_name.trim() : ref,
              domain: (typeof o.domain === 'string' ? o.domain : 'artifact_knowledge') as 'artifact_knowledge',
            };
          }
          return null;
        })
        .filter((x): x is { asset_ref: string; display_name: string; domain: 'artifact_knowledge' } => x !== null);
      const note = typeof args.irreversible_note === 'string' ? args.irreversible_note.trim() : '';
      const summary = typeof args.summary === 'string' && args.summary.trim() ? args.summary.trim() : `${title}: ${note}`;
      const riskScore =
        typeof args.risk_score === 'number' && Number.isFinite(args.risk_score)
          ? Math.max(0, Math.min(100, Math.round(args.risk_score)))
          : 60;
      const actionKind =
        args.action_kind === 'delete_cache' ||
        args.action_kind === 'archive_artifact' ||
        args.action_kind === 'stop_idle_port' ||
        args.action_kind === 'cancel_zombie_task' ||
        args.action_kind === 'review_subscription' ||
        args.action_kind === 'custom'
          ? args.action_kind
          : 'custom';
      if (!title || affected.length === 0 || !note) {
        return {
          status: 'error',
          content: JSON.stringify({
            error: 'invalid_argument',
            message: 'title, affected_assets (non-empty), and irreversible_note are required.',
          }),
        };
      }
      const hub = assetHubFor(ctx.control);
      const proposal = hub.steward.createProposal(ctx.owner, {
        title,
        summary,
        risk_score: riskScore,
        action_kind: actionKind,
        affected_assets: affected,
        irreversible_note: note,
        ...(typeof args.estimated_reclaim_bytes === 'number' ? { estimated_reclaim_bytes: args.estimated_reclaim_bytes } : {}),
      });
      return {
        status: 'approval_required',
        content: JSON.stringify({
          approval_required: true,
          tier: 2,
          tool: 'steward_cleanup_proposal',
          proposal_ref: proposal.proposal_ref,
          proposal_digest: proposal.proposal_digest,
          status: proposal.status,
          message: 'Cleanup proposal created in pending_approval state; requires owner confirmation.',
        }),
        preview: `proposal ${proposal.proposal_ref} (pending_approval)`,
      };
    }

    case 'office_send_message': {
      const recipient = typeof args.recipient === 'string' ? args.recipient.trim() : '';
      const body = typeof args.body === 'string' ? args.body.trim() : '';
      if (!recipient || !body) {
        return { status: 'error', content: JSON.stringify({ error: 'invalid_argument', message: 'recipient and body are required.' }) };
      }
      const gated = defaultTier2Gate(ctx, 'office_send_message', `Send message to ${recipient}: ${body.slice(0, 100)}`, 'office.im');
      return {
        status: 'approval_required',
        content: JSON.stringify({
          approval_required: true,
          tier: 2,
          tool: 'office_send_message',
          ...gated,
          message: 'Outbound message requires Tier 2 owner approval before sending.',
        }),
        preview: `approval required (${gated.approval_ref})`,
      };
    }

    case 'calendar_invite': {
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      const attendees = Array.isArray(args.attendees) ? args.attendees.filter((a): a is string => typeof a === 'string') : [];
      if (!title || attendees.length === 0) {
        return { status: 'error', content: JSON.stringify({ error: 'invalid_argument', message: 'title and attendees are required.' }) };
      }
      const gated = defaultTier2Gate(ctx, 'calendar_invite', `Invite ${attendees.join(', ')} to "${title}"`, 'office.calendar');
      return {
        status: 'approval_required',
        content: JSON.stringify({
          approval_required: true,
          tier: 2,
          tool: 'calendar_invite',
          ...gated,
          message: 'Calendar invitation requires Tier 2 owner approval before sending.',
        }),
        preview: `approval required (${gated.approval_ref})`,
      };
    }

    case 'document_writeback': {
      const docRef = typeof args.document_ref === 'string' ? args.document_ref.trim() : '';
      const summary = typeof args.summary === 'string' ? args.summary.trim() : '';
      if (!docRef || !summary) {
        return { status: 'error', content: JSON.stringify({ error: 'invalid_argument', message: 'document_ref and summary are required.' }) };
      }
      const gated = defaultTier2Gate(ctx, 'document_writeback', `Write back to ${docRef}: ${summary.slice(0, 100)}`, 'office.docs');
      return {
        status: 'approval_required',
        content: JSON.stringify({
          approval_required: true,
          tier: 2,
          tool: 'document_writeback',
          ...gated,
          message: 'External document writeback requires Tier 2 owner approval.',
        }),
        preview: `approval required (${gated.approval_ref})`,
      };
    }

    // ---- Wave 15A Task DAG & Draft Tools ----
    case 'task_dag_status': {
      const includeDone = args.include_done === true;
      type TodoDagRow = ReturnType<typeof ctx.control.todos.list>[number] & {
        draft_status?: 'pending_confirm' | 'confirmed' | 'discarded';
        use_worktree?: boolean;
        worktree_branch?: string;
        acceptance_criteria?: string;
      };
      const all = ctx.control.todos.list(ctx.owner) as TodoDagRow[];
      const byRef = new Map(all.map((t) => [t.todo_ref, t]));
      const pendingDrafts: TodoDagRow[] = [];
      const inReview: TodoDagRow[] = [];
      const blocked: Array<{ todo: TodoDagRow; unfinished_blockers: string[] }> = [];
      const ready: TodoDagRow[] = [];
      const doing: TodoDagRow[] = [];
      let doneCount = 0;
      let cancelledCount = 0;

      for (const t of all) {
        if (t.status === 'done') {
          doneCount += 1;
          continue;
        }
        if (t.status === 'cancelled') {
          cancelledCount += 1;
          continue;
        }
        if (t.draft_status === 'pending_confirm') {
          pendingDrafts.push(t);
          continue;
        }
        if (t.review_needed === true) {
          inReview.push(t);
          continue;
        }
        const unfinished = (t.blocked_by ?? []).filter((depRef) => {
          const dep = byRef.get(depRef);
          return !dep || (dep.status !== 'done' && dep.review_needed !== true);
        });
        if (t.status === 'blocked' || unfinished.length > 0) {
          blocked.push({ todo: t, unfinished_blockers: unfinished });
          continue;
        }
        if (t.status === 'doing') {
          doing.push(t);
          continue;
        }
        ready.push(t);
      }

      const project = (t: TodoDagRow) => ({
        todo_ref: t.todo_ref,
        title: t.title,
        status: t.status,
        priority: t.priority,
        ...(t.draft_status ? { draft_status: t.draft_status } : {}),
        ...(t.assignee ? { assignee: t.assignee } : {}),
        ...(t.blocked_by.length ? { blocked_by: t.blocked_by } : {}),
        ...(t.worktree_branch ? { worktree_branch: t.worktree_branch } : {}),
      });

      const payload = {
        total: all.length,
        counts: {
          pending_drafts: pendingDrafts.length,
          ready: ready.length,
          doing: doing.length,
          blocked: blocked.length,
          in_review: inReview.length,
          done: doneCount,
          cancelled: cancelledCount,
        },
        pending_drafts: pendingDrafts.slice(0, 15).map(project),
        ready_tasks: ready.slice(0, 15).map(project),
        doing_tasks: doing.slice(0, 15).map(project),
        blocked_tasks: blocked.slice(0, 15).map(({ todo, unfinished_blockers }) => ({
          ...project(todo),
          unfinished_blockers,
        })),
        in_review_tasks: inReview.slice(0, 15).map(project),
        ...(includeDone
          ? {
              done_tasks: all.filter((t) => t.status === 'done').slice(0, 10).map(project),
            }
          : {}),
      };

      return {
        status: 'ok',
        content: JSON.stringify(payload),
        preview: `drafts=${pendingDrafts.length} ready=${ready.length} blocked=${blocked.length} in_review=${inReview.length}`,
      };
    }

    case 'draft_task': {
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      const description =
        typeof args.description === 'string'
          ? args.description.trim()
          : typeof args.body === 'string'
            ? args.body.trim()
            : '';
      if (!title || !description) {
        return {
          status: 'error',
          content: JSON.stringify({ error: 'invalid_argument', message: 'title and description are required.' }),
        };
      }
      const assigneeBotRef =
        typeof args.assignee_bot_ref === 'string' && args.assignee_bot_ref.trim()
          ? args.assignee_bot_ref.trim()
          : undefined;
      const blockedBy = Array.isArray(args.blocked_by)
        ? [...new Set(args.blocked_by.filter((r): r is string => typeof r === 'string' && r.trim().length > 0).map((r) => r.trim()))]
        : [];
      const useWorktree = args.use_worktree === true;
      const acceptanceCriteria =
        typeof args.acceptance_criteria === 'string' && args.acceptance_criteria.trim()
          ? args.acceptance_criteria.trim()
          : undefined;

      try {
        const todosSvc = ctx.control.todos as unknown as {
          createDraft?: (
            owner: string,
            input: Record<string, unknown>,
            idempotencyKey?: string,
          ) => { replayed?: boolean; todo: Record<string, unknown> };
        };
        const idempotencyKey = `native_draft_${crypto.randomUUID()}`;
        if ('createDraft' in ctx.control.todos && typeof todosSvc.createDraft === 'function') {
          const res = await Promise.resolve(
            todosSvc.createDraft(
              ctx.owner,
              {
                title,
                body: description,
                ...(assigneeBotRef ? { assignee: { kind: 'bot', ref: assigneeBotRef } } : {}),
                ...(blockedBy.length ? { blocked_by: blockedBy } : {}),
                use_worktree: useWorktree,
                ...(acceptanceCriteria ? { acceptance_criteria: acceptanceCriteria } : {}),
              },
              idempotencyKey,
            ),
          );
          const t = res.todo;
          return {
            status: 'ok',
            content: JSON.stringify({
              todo_ref: t.todo_ref,
              title: t.title,
              status: t.status,
              draft_status: t.draft_status ?? 'pending_confirm',
              use_worktree: t.use_worktree ?? useWorktree,
              blocked_by: t.blocked_by ?? blockedBy,
              ...(t.acceptance_criteria ? { acceptance_criteria: t.acceptance_criteria } : {}),
            }),
            preview: `drafted task ${String(t.todo_ref)} (pending_confirm)`,
          };
        }

        const created = ctx.control.todos.create(
          ctx.owner,
          {
            title,
            body: description,
            source: 'bot',
            ...(assigneeBotRef ? { assignee: { kind: 'bot', ref: assigneeBotRef } } : {}),
            ...(blockedBy.length ? { blocked_by: blockedBy } : {}),
          },
          idempotencyKey,
        );
        const stored = ctx.control.store.todos.get(created.todo.todo_ref) as (typeof created.todo & {
          draft_status?: string;
          use_worktree?: boolean;
          acceptance_criteria?: string;
        }) | undefined;
        if (stored) {
          stored.draft_status = 'pending_confirm';
          stored.use_worktree = useWorktree;
          if (acceptanceCriteria) stored.acceptance_criteria = acceptanceCriteria;
          stored.status_note = '草稿待确认（pending_confirm）';
        }
        return {
          status: 'ok',
          content: JSON.stringify({
            todo_ref: created.todo.todo_ref,
            title: created.todo.title,
            status: created.todo.status,
            draft_status: 'pending_confirm',
            use_worktree: useWorktree,
            blocked_by: created.todo.blocked_by,
            ...(acceptanceCriteria ? { acceptance_criteria: acceptanceCriteria } : {}),
          }),
          preview: `drafted task ${created.todo.todo_ref} (pending_confirm)`,
        };
      } catch (err) {
        return {
          status: 'error',
          content: JSON.stringify({
            error: (err as { code?: string })?.code ?? 'draft_task_failed',
            message: err instanceof Error ? err.message : String(err),
          }),
        };
      }
    }

    case 'task_comment': {
      const todoRef = typeof args.todo_ref === 'string' ? args.todo_ref.trim() : '';
      const body = typeof args.body === 'string' ? args.body.trim() : '';
      if (!todoRef || !body) {
        return {
          status: 'error',
          content: JSON.stringify({ error: 'invalid_argument', message: 'todo_ref and body are required.' }),
        };
      }
      const resumeRun = typeof args.resume_run === 'boolean' ? args.resume_run : false;
      try {
        const todosSvc = ctx.control.todos as unknown as {
          addComment?: (
            owner: string,
            ref: string,
            input: { body: string; author_kind: 'user' | 'bot' | 'system'; author_ref?: string; resume_run?: boolean },
          ) => Promise<{ todo: Record<string, unknown>; comment: Record<string, unknown>; dispatched_run_ref?: string }> | { todo: Record<string, unknown>; comment: Record<string, unknown>; dispatched_run_ref?: string };
        };
        if ('addComment' in ctx.control.todos && typeof todosSvc.addComment === 'function') {
          const res = await Promise.resolve(
            todosSvc.addComment(ctx.owner, todoRef, {
              body: body.slice(0, 2000),
              author_kind: 'bot',
              author_ref: ctx.botRef,
              resume_run: resumeRun,
            }),
          );
          return {
            status: 'ok',
            content: JSON.stringify({
              todo_ref: todoRef,
              comment: res.comment,
              ...(res.dispatched_run_ref ? { dispatched_run_ref: res.dispatched_run_ref } : {}),
            }),
            preview: `commented on ${todoRef}`,
          };
        }

        const todo = ctx.control.todos.get(ctx.owner, todoRef) as ReturnType<typeof ctx.control.todos.get> & {
          comments?: Array<{
            comment_ref: string;
            author_kind: 'user' | 'bot' | 'system';
            author_ref?: string;
            body: string;
            created_at: string;
          }>;
        };
        const comment = {
          comment_ref: 'cmt_' + crypto.randomUUID().replaceAll('-', '').slice(0, 12),
          author_kind: 'bot' as const,
          author_ref: ctx.botRef,
          body: body.slice(0, 2000),
          created_at: new Date().toISOString(),
        };
        if (!Array.isArray(todo.comments)) todo.comments = [];
        todo.comments.push(comment);
        todo.status_note = comment.body.slice(0, 200);
        todo.revision += 1;
        todo.updated_at = comment.created_at;
        return {
          status: 'ok',
          content: JSON.stringify({
            todo_ref: todo.todo_ref,
            comment,
            status_note: todo.status_note,
          }),
          preview: `commented on ${todo.todo_ref}`,
        };
      } catch (err) {
        return {
          status: 'error',
          content: JSON.stringify({
            error: (err as { code?: string })?.code ?? 'task_comment_failed',
            message: err instanceof Error ? err.message : String(err),
          }),
        };
      }
    }

    // ---- Wave 15C Yeisme Toolchain & Media Tools ----
    case 'yeisme_tools_status': {
      const mgr = ctx.mcpClient ?? mcpClientFor(ctx.control);
      const servers = mgr.listServers(ctx.owner);
      const byId = new Map<string, (typeof servers)[number]>();
      for (const s of servers) {
        if (s.preset_id) byId.set(s.preset_id, s);
        byId.set(s.server_ref, s);
      }
      const mcpServers = YEISME_MCP_PRESET_IDS.map((presetId) => {
        const srv = byId.get(presetId);
        return {
          id: presetId,
          configured: Boolean(srv),
          enabled: srv?.enabled ?? false,
          state: srv?.state ?? 'not_configured',
          transport: srv?.transport ?? null,
          tool_count: srv?.tools.length ?? 0,
        };
      });
      const cliBinaries = Object.fromEntries(
        (['eikona', 'sonora', 'scaena', 'auctra', 'anatomia', 'mcp-gateway'] as const).map((bin) => [
          bin,
          Boolean(which(bin)),
        ]),
      );
      const isReady = (id: 'eikona' | 'sonora' | 'scaena') => {
        const direct = byId.get(id);
        const unified = byId.get('yeisme-unified-mcp');
        return (
          (direct?.enabled && direct.state === 'connected') ||
          (unified?.enabled && unified.state === 'connected') ||
          Boolean(cliBinaries[id])
        );
      };
      const payload = {
        mcp_servers: mcpServers,
        cli_binaries: cliBinaries,
        readiness: {
          image: isReady('eikona'),
          audio: isReady('sonora'),
          video: isReady('scaena'),
        },
      };
      return {
        status: 'ok',
        content: JSON.stringify(payload),
        preview: `yeisme image=${payload.readiness.image} audio=${payload.readiness.audio} video=${payload.readiness.video}`,
      };
    }

    case 'media_generate_image': {
      const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
      if (!prompt) {
        return { status: 'error', content: JSON.stringify({ error: 'invalid_argument', message: 'prompt is required.' }) };
      }
      const payload: Record<string, unknown> = {
        kind: 'image',
        prompt,
        ...(typeof args.aspect_ratio === 'string' ? { aspect_ratio: args.aspect_ratio } : {}),
        ...(typeof args.quality === 'string' ? { quality: args.quality } : {}),
        ...(typeof args.mode === 'string' ? { mode: args.mode } : {}),
        ...(typeof args.model_ref === 'string' ? { model_ref: args.model_ref } : {}),
        ...(Array.isArray(args.reference_uris) ? { reference_uris: args.reference_uris } : {}),
      };
      return executeTier2MediaTool(
        ctx,
        'media_generate_image',
        args,
        payload,
        `Generate image: ${prompt.slice(0, 120)}`,
        'media.eikona',
      );
    }

    case 'media_generate_video': {
      const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
      if (!prompt) {
        return { status: 'error', content: JSON.stringify({ error: 'invalid_argument', message: 'prompt is required.' }) };
      }
      const kind = args.kind === 'video_i2v' ? 'video_i2v' : 'video_t2v';
      const route = args.route === 'scaena_shot' ? 'scaena_shot' : 'aigora_gateway';
      const payload: Record<string, unknown> = {
        kind,
        route,
        prompt,
        ...(typeof args.aspect_ratio === 'string' ? { aspect_ratio: args.aspect_ratio } : {}),
        ...(args.duration_s === 5 || args.duration_s === 10 || args.duration_s === 15 ? { duration_s: args.duration_s } : {}),
        ...(args.resolution === '720p' || args.resolution === '1080p' ? { resolution: args.resolution } : {}),
        ...(typeof args.model_ref === 'string' ? { model_ref: args.model_ref } : {}),
        ...(Array.isArray(args.reference_uris) ? { reference_uris: args.reference_uris } : {}),
        ...(args.scaena_binding && typeof args.scaena_binding === 'object' ? { scaena_binding: args.scaena_binding } : {}),
      };
      return executeTier2MediaTool(
        ctx,
        'media_generate_video',
        args,
        payload,
        `Generate ${kind} (${route}): ${prompt.slice(0, 120)}`,
        route === 'scaena_shot' ? 'media.scaena' : 'media.aigora',
      );
    }

    case 'media_generate_audio': {
      const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
      if (!prompt) {
        return { status: 'error', content: JSON.stringify({ error: 'invalid_argument', message: 'prompt is required.' }) };
      }
      const kind = args.kind === 'audio_sfx' ? 'audio_sfx' : 'audio_tts';
      const payload: Record<string, unknown> = {
        kind,
        prompt,
        ...(typeof args.voice_ref === 'string' && args.voice_ref.trim() ? { voice_ref: args.voice_ref.trim() } : {}),
        ...(args.audio_format === 'wav' || args.audio_format === 'mp3' ? { audio_format: args.audio_format } : {}),
        ...(typeof args.quality === 'string' ? { quality: args.quality } : {}),
        ...(typeof args.model_ref === 'string' ? { model_ref: args.model_ref } : {}),
        ...(Array.isArray(args.reference_uris) ? { reference_uris: args.reference_uris } : {}),
      };
      return executeTier2MediaTool(
        ctx,
        'media_generate_audio',
        args,
        payload,
        `Generate ${kind}: ${prompt.slice(0, 120)}`,
        'media.sonora',
      );
    }

    default:
      return {
        status: 'error',
        content: JSON.stringify({ error: 'unimplemented_tool', message: `Tool ${name} is not implemented.` }),
      };
  }
}
