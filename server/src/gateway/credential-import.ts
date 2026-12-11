import { createHash, randomBytes } from 'node:crypto';
import { ControlPlaneApiError } from '../errors.js';
import { GATEWAY_WIRES, type GatewayWire, type ModelGateway } from './model-gateway.js';

/**
 * Explicit third-party credential import (design §2.6). The owner pastes the key and confirms
 * source / scope / revoke path; nothing is scanned. The import waits on a Tier 2 Approval and the key
 * lives only in the gateway vault (memory). After a restart the import shows `needs_reimport`.
 */
export type CredentialImportStatus = 'pending_approval' | 'active' | 'denied' | 'revoked' | 'needs_reimport';
export type CredentialImportInput = {
  source?: { kind?: string; label?: string };
  scope?: { route_refs?: string[]; bot_refs?: string[] };
  revoke_via?: string;
  secret?: string;
  route?: { upstream_base_url?: string; models?: string[]; wires?: string[]; price?: { input_per_mtok_minor: number; output_per_mtok_minor: number }; currency?: string };
};
export type CredentialImport = {
  ref: string;
  owner_ref: string;
  status: CredentialImportStatus;
  source: { kind: 'file' | 'keychain' | 'paste'; label: string };
  scope: { route_refs: string[]; bot_refs: string[] };
  revoke_via: string;
  upstream_host?: string;
  payload_digest: string;
  approval_ref?: string;
  credential_ref?: string;
  created_at: string;
  updated_at: string;
};

const SOURCE_KINDS = ['file', 'keychain', 'paste'] as const;
const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

export class CredentialImports {
  private readonly items = new Map<string, CredentialImport>();
  private readonly secrets = new Map<string, string>();
  private readonly routeSpecs = new Map<string, NonNullable<CredentialImportInput['route']>>();

  constructor(private readonly gateway: ModelGateway, private readonly now: () => string = () => new Date().toISOString()) {}

  /** Validate the three confirmations and park the secret until the Tier 2 Approval resolves. */
  request(owner: string, input: CredentialImportInput): CredentialImport {
    const label = str(input.source?.label, 200);
    const kind = SOURCE_KINDS.find((k) => k === input.source?.kind);
    const routeRefs = (input.scope?.route_refs ?? []).map((r) => str(r, 120)).filter((r): r is string => Boolean(r));
    const revokeVia = str(input.revoke_via, 200);
    const missing = [!kind || !label ? 'source' : '', routeRefs.length ? '' : 'scope', revokeVia ? '' : 'revoke_via'].filter(Boolean);
    if (missing.length) throw new ControlPlaneApiError(400, 'import_confirmation_missing', `Confirm ${missing.join(', ')} before importing.`, false, 'confirm_import', undefined, { missing });
    const secret = typeof input.secret === 'string' ? input.secret.trim() : '';
    if (secret.length < 8 || secret.length > 4096) throw new ControlPlaneApiError(400, 'import_secret_invalid', 'Paste the credential value to import.');
    let upstreamHost: string | undefined;
    if (input.route?.upstream_base_url) {
      let u: URL;
      try { u = new URL(input.route.upstream_base_url); } catch { throw new ControlPlaneApiError(400, 'route_upstream_invalid', 'Route upstream must be an https URL.'); }
      if (u.protocol !== 'https:') throw new ControlPlaneApiError(400, 'route_upstream_invalid', 'Route upstream must be an https URL.');
      const wires = (input.route.wires ?? []).filter((w) => (GATEWAY_WIRES as readonly string[]).includes(w));
      if (!wires.length) throw new ControlPlaneApiError(400, 'gateway_wire_invalid', `route.wires must include one of ${GATEWAY_WIRES.join(', ')}.`);
      upstreamHost = u.hostname;
    } else if (!routeRefs.every((r) => this.gateway.listRoutes().some((x) => x.route_ref === r))) {
      throw new ControlPlaneApiError(400, 'route_not_configured', 'Unknown route_ref; include route.upstream_base_url to create it.');
    }
    const botRefs = (input.scope?.bot_refs ?? []).map((b) => str(b, 120)).filter((b): b is string => Boolean(b));
    const at = this.now();
    // The digest binds what the owner approves (source, scope, upstream, key fingerprint) without exposing the key.
    const digest = `sha256:${createHash('sha256').update(JSON.stringify({ kind, label, routeRefs, botRefs, revokeVia, upstreamHost, fp: createHash('sha256').update(secret).digest('hex') })).digest('hex')}`;
    const item: CredentialImport = {
      ref: `cimp_${randomBytes(8).toString('hex')}`, owner_ref: owner, status: 'pending_approval',
      source: { kind: kind!, label: label! }, scope: { route_refs: routeRefs, bot_refs: botRefs }, revoke_via: revokeVia!,
      ...(upstreamHost ? { upstream_host: upstreamHost } : {}), payload_digest: digest, created_at: at, updated_at: at,
    };
    this.items.set(item.ref, item);
    this.secrets.set(item.ref, secret);
    if (input.route) this.routeSpecs.set(item.ref, input.route);
    return { ...item };
  }

  attachApproval(ref: string, approvalRef: string): void {
    const item = this.items.get(ref);
    if (item) item.approval_ref = approvalRef;
  }

  decided(ref: string, decision: 'approved' | 'denied'): CredentialImport | undefined {
    const item = this.items.get(ref);
    if (!item || item.status !== 'pending_approval') return undefined;
    const secret = this.secrets.get(ref);
    this.secrets.delete(ref);
    item.updated_at = this.now();
    if (decision === 'denied' || !secret) {
      item.status = 'denied';
      return { ...item };
    }
    const credentialRef = this.gateway.credentials.put(secret);
    const spec = this.routeSpecs.get(ref);
    this.routeSpecs.delete(ref);
    for (const routeRef of item.scope.route_refs) {
      if (spec?.upstream_base_url) {
        this.gateway.configureRoute({
          route_ref: routeRef, upstream_base_url: spec.upstream_base_url,
          wires: (spec.wires ?? []).filter((w): w is GatewayWire => (GATEWAY_WIRES as readonly string[]).includes(w)),
          models: (spec.models ?? []).map(String).slice(0, 50),
          ...(item.scope.bot_refs.length ? { bots: [...item.scope.bot_refs] } : {}),
          ...(spec.price ? { price: spec.price } : {}), ...(spec.currency ? { currency: spec.currency } : {}),
        });
      }
      this.gateway.bindCredential(routeRef, credentialRef);
    }
    item.credential_ref = credentialRef;
    item.status = 'active';
    return { ...item };
  }

  revoke(owner: string, ref: string): CredentialImport | undefined {
    const item = this.items.get(ref);
    if (!item || item.owner_ref !== owner) return undefined;
    if (item.credential_ref) {
      this.gateway.credentials.revoke(item.credential_ref);
      for (const routeRef of item.scope.route_refs) this.gateway.bindCredential(routeRef, undefined);
    }
    this.secrets.delete(ref);
    item.status = 'revoked';
    item.updated_at = this.now();
    return { ...item };
  }

  get(owner: string, ref: string): CredentialImport | undefined {
    const item = this.items.get(ref);
    return item && item.owner_ref === owner ? this.project(item) : undefined;
  }

  list(owner: string): CredentialImport[] {
    return [...this.items.values()].filter((i) => i.owner_ref === owner).map((i) => this.project(i));
  }

  private project(item: CredentialImport): CredentialImport {
    const lost = item.status === 'active' && (!item.credential_ref || !this.gateway.credentials.has(item.credential_ref));
    return { ...item, ...(lost ? { status: 'needs_reimport' as const } : {}) };
  }
}
