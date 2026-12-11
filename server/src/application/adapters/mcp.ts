import type { CanonicalResult } from '../contracts.js';
import type { DispatcherRequest } from '../dispatcher.js';
import type { ApplicationIdentityContext } from '../identity.js';
import { renderMcpResult, type McpRender } from '../renderers.js';
import { projectCanonicalResult } from '../result.js';

export type McpApplicationInput = {
  action: string;
  params?: Record<string, unknown>;
  idempotency_key?: string;
  confirm_digest?: string;
  expected_revision?: number;
  payload_digest?: string;
  request_ref?: string;
};

export type McpApplicationAdapterOptions = {
  dispatch: (request: DispatcherRequest) => Promise<CanonicalResult>;
  catalog?: (query?: string) => unknown;
  capabilities?: () => unknown;
};

/** MCP tool inputs become one dispatcher request; business failures stay structured. */
export async function executeMcpApplication(options: McpApplicationAdapterOptions, owner_ref: string, actor_ref: string, input: McpApplicationInput): Promise<McpRender> {
  const request_ref = input.request_ref ?? `mcp_${Date.now()}`;
  const identity: ApplicationIdentityContext = {
    owner_ref, actor_ref, source_kind: 'mcp', client_ref: 'mcp', request_ref, correlation_ref: request_ref,
  };
  const result = await options.dispatch({
    action: input.action,
    params: input.params ?? {},
    identity,
    idempotency_key: input.idempotency_key,
    confirm_digest: input.confirm_digest,
    expected_revision: input.expected_revision,
    payload_digest: input.payload_digest,
  });
  return renderMcpResult(projectCanonicalResult(result));
}

export function createMcpApplicationAdapter(options: McpApplicationAdapterOptions) {
  return {
    execute: (owner_ref: string, actor_ref: string, input: McpApplicationInput) => executeMcpApplication(options, owner_ref, actor_ref, input),
    search: (query?: string) => options.catalog?.(query) ?? { actions: [] },
    resource: (name: 'capabilities' | 'catalog') => name === 'capabilities' ? (options.capabilities?.() ?? {}) : (options.catalog?.() ?? { actions: [] }),
  };
}

export function mcpProtocolError(code: number, message: string): { code: number; message: string } {
  return { code, message };
}
