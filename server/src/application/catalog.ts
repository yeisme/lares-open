import { ACTION_CATALOG, searchActionCatalog, type ActionDescriptor } from '../team-playbooks.js';
import {
  APPLICATION_ERROR_CODES,
  APPLICATION_ERROR_REGISTRY,
  CONTROL_PLANE_ERROR_REGISTRY,
  type ApplicationErrorCode,
  type RecoveryKind,
} from './contracts.js';

export const APPLICATION_ACTION_CATALOG_SCHEMA = 'assistant.action_catalog.v1' as const;
export const APPLICATION_ERROR_CATALOG_SCHEMA = 'assistant.error_catalog.v1' as const;
export const APPLICATION_RECOVERY_CATALOG_SCHEMA = 'assistant.recovery_catalog.v1' as const;

export type ApplicationActionCatalogEntry = ActionDescriptor;
export type ApplicationRecoveryCatalogEntry = { kind: RecoveryKind; retryable: boolean; action?: string };

export const APPLICATION_ACTION_CATALOG: readonly ApplicationActionCatalogEntry[] = Object.freeze(ACTION_CATALOG);
export const APPLICATION_ERROR_CATALOG: Readonly<Record<ApplicationErrorCode, { retryable: boolean; recovery: RecoveryKind }>> = Object.freeze(
  Object.fromEntries(APPLICATION_ERROR_CODES.map((code) => {
    const policy = APPLICATION_ERROR_REGISTRY[code];
    return [code, { retryable: policy.retry, recovery: policy.recovery }];
  })) as Record<ApplicationErrorCode, { retryable: boolean; recovery: RecoveryKind }>,
);
export const APPLICATION_RECOVERY_CATALOG: Readonly<Record<RecoveryKind, ApplicationRecoveryCatalogEntry>> = Object.freeze({
  none: { kind: 'none', retryable: false },
  poll: { kind: 'poll', retryable: true, action: 'application.poll' },
  reconcile: { kind: 'reconcile', retryable: false, action: 'run.reconcile' },
  ask_owner: { kind: 'ask_owner', retryable: false },
});

export function applicationCatalog(query?: string, domain?: string) {
  return Object.freeze(searchActionCatalog(query, domain).map((entry) => ({ ...entry })));
}

export function applicationCatalogDocument(query?: string, domain?: string) {
  return {
    schema_version: APPLICATION_ACTION_CATALOG_SCHEMA,
    actions: applicationCatalog(query, domain),
    errors: APPLICATION_ERROR_CATALOG,
    recovery: APPLICATION_RECOVERY_CATALOG,
    control_plane_errors: CONTROL_PLANE_ERROR_REGISTRY,
  };
}
