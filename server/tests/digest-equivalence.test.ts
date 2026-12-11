import { describe, expect, test } from 'bun:test';
import { applicationPayloadDigest, assertResourceRevision, nextResourceRevision, normalizeApplicationParams, payloadDigestFromEntry } from '../src/application/index.js';

describe('application payload digest equivalence', () => {
  const schema = {
    type: 'object',
    properties: {
      run_ref: { type: 'string' },
      mode: { type: 'string', default: 'safe' },
      prompt: { type: 'string' },
    },
    additionalProperties: false,
  };

  test('HTTP body, CLI args, and MCP params produce the same digest', () => {
    const http = { body: { prompt: '同一语义', run_ref: 'run_1' } };
    const cli = { args: { run_ref: 'run_1', prompt: '同一语义', mode: 'safe' } };
    const mcp = { params: { mode: 'safe', prompt: '同一语义', run_ref: 'run_1' } };
    const digests = [http, cli, mcp].map((entry) => payloadDigestFromEntry(entry, schema));
    expect(new Set(digests).size).toBe(1);
  });

  test('unknown fields are rejected and resource revisions are monotonic', () => {
    expect(() => normalizeApplicationParams({ prompt: 'x', unknown: true }, schema)).toThrow('invalid_params');
    expect(nextResourceRevision(undefined)).toBe(1);
    expect(nextResourceRevision(3)).toBe(4);
    expect(() => assertResourceRevision(3, 2)).toThrow('revision_conflict');
  });

  test('object key order and omitted/default values do not change the digest', () => {
    const left = applicationPayloadDigest({ run_ref: 'run_1', prompt: 'x' }, schema);
    const right = applicationPayloadDigest({ prompt: 'x', mode: 'safe', run_ref: 'run_1' }, schema);
    expect(left).toBe(right);
    expect(normalizeApplicationParams({ prompt: 'x', run_ref: 'run_1' }, schema)).toEqual({ mode: 'safe', prompt: 'x', run_ref: 'run_1' });
  });
});
