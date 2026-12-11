import type { ControlPlane } from '../../core.js';
import { ControlPlaneApiError } from '../../errors.js';
import { mcpClientFor } from '../../http/server.js';

export type Editroom = {
  has(name: string): boolean;
  call(name: string, params: Record<string, unknown>): Promise<Record<string, unknown>>;
};
export function connectedEditroom(control: ControlPlane, owner: string): Editroom | undefined {
  const mgr = mcpClientFor(control);
  const server = mgr.listServers(owner).find((s) =>
    s.enabled && s.state === 'connected' && /editroom/i.test([s.preset_id, s.display_name, s.server_ref].join(' '))
  );
  if (!server) return;
  const names = new Set(server.tools.map((t) => t.name));
  return {
    has: (name) => names.has(name),
    async call(name, params) {
      if (!names.has(name)) {
        throw new ControlPlaneApiError(
          503,
          'editroom_unavailable',
          'Editroom does not advertise the required tool.',
        );
      }
      const result = await mgr.callTool(owner, server.server_ref, name, params, undefined, {
        initializeFirst: !['list_media', 'analyze_media', 'get_transcript', 'get_project'].includes(name),
      });
      if (!result.ok || result.isError) {
        throw new ControlPlaneApiError(
          502,
          'editroom_call_failed',
          'Editroom did not confirm the operation.',
        );
      }
      if (result.structuredContent && typeof result.structuredContent === 'object') {
        return result
          .structuredContent as Record<string, unknown>;
      }
      try {
        return JSON.parse(result.text);
      } catch {
        if (
          ['list_media', 'get_project', 'analyze_media', 'get_transcript'].includes(name)
        ) {
          throw new ControlPlaneApiError(
            502,
            'editroom_response_invalid',
            'Editroom returned an unreadable project or media response.',
          );
        }
        return {};
      }
    },
  };
}
