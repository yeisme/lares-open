import { expect, test } from 'bun:test';
import { buildCanonicalResult } from '../src/application/result.js';
import { renderCliResult, renderHttpResult, renderMcpResult } from '../src/application/renderers.js';

test('secret-shaped refs are rejected from every result surface', () => {
  const result = buildCanonicalResult({ command_ref: 'api-key=SECRET', action: 'https://provider.test/x', status: 'unknown', resource: { kind: 'run', ref: '/root/private', revision: 1 }, receipt_ref: '\\\\host\\secret', events: { cursor: 'safe', url: 'C:\\Users\\alice\\x' } });
  const surfaces = [JSON.stringify(result), renderCliResult(result, 'json'), renderCliResult(result, 'agent'), renderCliResult(result, 'events'), renderCliResult(result, 'explain'), JSON.stringify(renderHttpResult(result)), JSON.stringify(renderMcpResult(result))].join('\n');
  expect(surfaces).not.toContain('SECRET'); expect(surfaces).not.toContain('/root/private'); expect(surfaces).not.toContain('provider.test'); expect(surfaces).not.toContain('Users\\alice');
});
