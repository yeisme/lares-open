import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import type { CredentialImportInput } from './credential-import.js';
import type { LaunchInput } from './model-gateway.js';

/**
 * Owner-side gateway routes on the main API (the gateway itself listens on its own 127.0.0.1 port).
 * POST /v1/gateway/launch is control-plane internal; CLI/MCP only read /v1/gateway/tokens.
 */
export async function dispatchGatewayRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  const method = request.method.toUpperCase();
  const json = async <T>() => (await request.json().catch(() => ({}))) as T;
  if (url.pathname === '/v1/gateway/launch' && method === 'POST') {
    control.assertWritable();
    return Response.json(await control.gateway.launchReserved(owner, await json<LaunchInput>()), { status: 201, headers: { 'cache-control': 'no-store' } });
  }
  if (url.pathname === '/v1/gateway/tokens' && method === 'GET') {
    return Response.json({ schema: 'lares.gateway_token.v1', port: control.gateway.port ?? null, tokens: control.gateway.listTokens(owner), routes: control.gateway.listRoutes() });
  }
  const tokenMatch = url.pathname.match(/^\/v1\/gateway\/tokens\/([^/]+)$/);
  if (tokenMatch && method === 'DELETE') {
    const revoked = control.gateway.revoke(owner, decodeURIComponent(tokenMatch[1]!));
    if (!revoked) throw new ControlPlaneApiError(404, 'gateway_token_not_found', 'Gateway token not found.');
    await control.gateway.settle();
    return Response.json(revoked);
  }
  if (url.pathname === '/v1/credentials/import' && method === 'POST') {
    return Response.json(control.requestCredentialImport(owner, await json<CredentialImportInput>()), { status: 202 });
  }
  if (url.pathname === '/v1/credentials' && method === 'GET') {
    return Response.json({ credentials: control.credentialImports.list(owner) });
  }
  const credMatch = url.pathname.match(/^\/v1\/credentials\/([^/]+)$/);
  if (credMatch && method === 'DELETE') {
    const revoked = control.revokeCredentialImport(owner, decodeURIComponent(credMatch[1]!));
    if (!revoked) throw new ControlPlaneApiError(404, 'credential_not_found', 'Credential import not found.');
    return Response.json(revoked);
  }
  return undefined;
}
