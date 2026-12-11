import { describe, expect, test } from 'bun:test';
import { resolveApplicationAction, validateApplicationInput, checkPermission, checkApproval, checkRevision, ApplicationValidationError } from '../src/application/validation.js';

describe('application catalog validation', () => {
  test('resolves canonical actions and compatibility aliases', () => {
    expect(resolveApplicationAction('system.capabilities').action).toBe('system.capabilities');
    expect(() => resolveApplicationAction('does.not.exist')).toThrow('action_not_found');
  });
  test('applies schema defaults and rejects undeclared/invalid params', () => {
    const value = validateApplicationInput({ action: 'system.capabilities', params: {} });
    expect(value.params).toEqual({});
    expect(() => validateApplicationInput({ action: 'system.capabilities', params: { secret: true } })).toThrow('invalid_params');
    expect(() => validateApplicationInput({ action: 'team.tree', params: {} })).toThrow('invalid_params');
  });
  test('maps approval and permission failures to stable code and recovery', () => {
    expect(() => checkPermission(false)).toThrow(new ApplicationValidationError('permission_denied'));
    expect(() => checkApproval(false)).toThrow(new ApplicationValidationError('approval_denied'));
    try { checkPermission(false); } catch (error) { expect(error).toMatchObject({ code: 'permission_denied', recovery: { recovery: 'ask_owner' } }); }
    try { checkApproval(false); } catch (error) { expect(error).toMatchObject({ code: 'approval_denied', recovery: { recovery: 'ask_owner' } }); }
  });
  test('maps revision conflict and approval digest mismatch', () => {
    expect(() => checkRevision(2, 1)).toThrow('revision_conflict');
    const descriptor = resolveApplicationAction('checkpoint.restore');
    if (descriptor.approval.confirm_digest) expect(() => validateApplicationInput({ action: descriptor.action, params: { checkpoint_ref: 'c' }, confirm_digest: 'wrong' })).toThrow('approval_digest_mismatch');
  });
});
