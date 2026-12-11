/**
 * 执行器审批回传（execution-spine design §4.4）的协议无关部分：
 * - 工具风险分级：只有 Tier ≤ 1 能被 brief bypass 自动应答；
 * - Codex app-server 审批请求 ↔ RuntimePermissionRequest / 应答体的映射（schema 由
 *   `codex app-server generate-json-schema` 0.169 核对）。
 */
import type { RuntimePermissionRequest } from './registry.js';

const TIER2 = /\b(git\s+push|push|deploy|publish|release|rm\s+-rf|delete|drop|curl|wget|ssh|scp|network|sudo|chmod|chown|npm\s+publish|kubectl|terraform)\b/i;
const TIER0 = /^(read|view|list|search|grep|glob|ls|cat|fetch_local|think|plan)(?:\b|_)/i;

/** 0 = 只读；1 = 本地写 / 本地命令；2 = 外部副作用或破坏性。拿不准时按 2 处理。 */
export function runtimeToolRiskTier(toolName: string): number {
  const t = toolName.trim();
  if (!t) return 2;
  if (TIER2.test(t)) return 2;
  if (TIER0.test(t)) return 0;
  if (/^(shell|bash|exec|command|run|edit|write|apply_patch|file|patch|bun|task|go|cargo)(?:\b|_)/i.test(t) || /\b(edit|write|test)\b/i.test(t)) return 1;
  return 2;
}

export const CODEX_APPROVAL_METHODS = [
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
  'execCommandApproval',
  'applyPatchApproval',
] as const;
export type CodexApprovalMethod = (typeof CODEX_APPROVAL_METHODS)[number];

export const isCodexApprovalMethod = (m: string | undefined): m is CodexApprovalMethod =>
  Boolean(m) && (CODEX_APPROVAL_METHODS as readonly string[]).includes(m!);

const str = (v: unknown) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map(String).join(' ') : '');

/** Codex 审批请求 → 统一的权限请求（threadKey 由调用方从 threadId 反查） */
export function codexApprovalToPermission(method: CodexApprovalMethod, params: Record<string, unknown>, threadKey: string): RuntimePermissionRequest {
  const command = str(params.command);
  const reason = str(params.reason);
  const toolName = method === 'item/commandExecution/requestApproval' || method === 'execCommandApproval'
    ? `shell: ${command || 'command'}`.slice(0, 160)
    : method === 'item/fileChange/requestApproval' || method === 'applyPatchApproval'
      ? 'apply_patch'
      : 'permissions';
  return {
    threadKey,
    toolName,
    summary: (reason || command || toolName).slice(0, 200),
    options: [
      { optionId: 'accept', name: '允许一次', kind: 'allow_once' },
      { optionId: 'decline', name: '拒绝', kind: 'reject_once' },
    ],
  };
}

/** 应答体：v2 方法用 accept/decline；旧版 exec/patch 用 approved/denied；permissions 只授予请求里的权限或空授予 */
export function codexApprovalResponse(method: CodexApprovalMethod, decision: 'approved' | 'denied', params: Record<string, unknown>): Record<string, unknown> {
  if (method === 'execCommandApproval' || method === 'applyPatchApproval') return { decision: decision === 'approved' ? 'approved' : 'denied' };
  if (method === 'item/permissions/requestApproval') {
    return decision === 'approved' ? { permissions: params.permissions ?? {}, scope: 'turn' } : { permissions: {} };
  }
  return { decision: decision === 'approved' ? 'accept' : 'decline' };
}
