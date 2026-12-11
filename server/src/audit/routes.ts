import { type AuditChainEntry, type AuditScope, verifyChain } from './chain.js';
import { exportAuditCsv, exportAuditJsonl } from './export.js';

type ReadTenantChain = (scope: AuditScope) => readonly AuditChainEntry[] | Promise<readonly AuditChainEntry[]>;

const badQuery = () => Response.json({ error: { code: 'invalid_argument', message: 'Invalid audit export format or date range.' } }, { status: 400 });

/** Mount after authorization. Scope comes from the authenticated context and
 * readChain returns that tenant's complete persisted chain in ascending order. */
export async function dispatchAuditExportRoutes(request: Request, url: URL, scope: AuditScope, readChain: ReadTenantChain): Promise<Response | undefined> {
  if (request.method !== 'GET' || url.pathname !== '/v1/audit/export') return undefined;
  if (!scope?.owner_ref || !scope.workspace_ref) {
    return Response.json({ error: { code: 'audit_scope_required' } }, { status: 403 });
  }
  const format = url.searchParams.get('format') ?? 'jsonl';
  if (format !== 'csv' && format !== 'jsonl') return badQuery();
  const since = url.searchParams.get('since');
  const until = url.searchParams.get('until');
  const from = since === null ? -Infinity : Date.parse(since);
  const to = until === null ? Infinity : Date.parse(until);
  if (Number.isNaN(from) || Number.isNaN(to) || from > to) return badQuery();

  const entries = await readChain(scope);
  if (entries.some((e) => e.owner_ref !== scope.owner_ref || e.workspace_ref !== scope.workspace_ref)) {
    return Response.json({ error: { code: 'audit_scope_mismatch' } }, { status: 500 });
  }
  const verification = verifyChain(entries);
  const rows = since === null && until === null ? entries : entries.filter((row) => {
    const at = Date.parse(row.created_at_iso);
    return at >= from && at <= to;
  });
  const csv = format === 'csv';
  return new Response(csv ? exportAuditCsv(rows) : exportAuditJsonl(rows), {
    headers: {
      'content-type': csv ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8',
      'content-disposition': `attachment; filename="audit.${format}"`,
      'cache-control': 'no-store',
      'x-audit-chain-verified': String(verification.valid),
      'x-audit-chain-checked': String(verification.checked),
      ...(verification.broken_at_seq !== undefined && { 'x-audit-chain-broken-at-seq': String(verification.broken_at_seq) }),
    },
  });
}
