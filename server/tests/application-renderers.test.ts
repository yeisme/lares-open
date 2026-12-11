import { expect, test } from 'bun:test';
import { buildCanonicalResult } from '../src/application/result.js';
import { httpStatusForResult, renderHttpResult, cliExitCode } from '../src/application/renderers.js';

test('HTTP transport statuses never alter canonical payload', () => {
  const result = buildCanonicalResult({ command_ref: 'cmd', action: 'run.start', status: 'accepted', accepted_at: '2026-01-01T00:00:00.000Z' });
  const a = renderHttpResult(result, { status: 202, legacy: false });
  const b = renderHttpResult(result, { status: 200, legacy: false });
  const c = renderHttpResult(result, { status: 409, legacy: false });
  expect(a.body).toEqual(b.body); expect(b.body).toEqual(c.body); expect(httpStatusForResult(result)).toBe(202);
});

test('CLI exit code table preserves unknown safety', () => {
  expect(cliExitCode(buildCanonicalResult({ command_ref: 'c', action: 'a', status: 'unknown' }))).toBe(4);
  expect(cliExitCode(buildCanonicalResult({ command_ref: 'c', action: 'a', status: 'reconcile_required' }))).toBe(4);
  expect(cliExitCode(buildCanonicalResult({ command_ref: 'c', action: 'a', status: 'failed', error_code: 'invalid_params' }))).toBe(2);
  expect(cliExitCode(buildCanonicalResult({ command_ref: 'c', action: 'a', status: 'failed', error_code: 'permission_denied' }))).toBe(3);
});
