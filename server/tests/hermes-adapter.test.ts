import {expect,test} from 'bun:test';
import {HermesRunsHttpAdapter} from '../src/core.js';

test('real Hermes adapter maps an accepted run without exposing credentials', async()=>{
  const original=globalThis.fetch;
  globalThis.fetch=Object.assign(async (_input:RequestInfo|URL, init?:RequestInit) => { const body=JSON.parse(String(init?.body)); expect(body.session_id).toBe('api:alice'); expect((init?.headers as Record<string,string>)['authorization']).toBe('Bearer test-only'); return Response.json({run_id:'run_real_1'},{status:202}); }, {preconnect: globalThis.fetch.preconnect});
  try { const adapter=new HermesRunsHttpAdapter('http://hermes.test','test-only'); expect(await adapter.createRun({sessionRef:'api:alice',inputRef:'sealed:1',idempotencyKey:'key-1',role:'lead'})).toEqual({kind:'accepted',hermesRunId:'run_real_1'}); } finally { globalThis.fetch=original; }
});

test('real Hermes adapter keeps unavailable gateway unknown', async()=>{
  const adapter=new HermesRunsHttpAdapter('http://127.0.0.1:1',undefined);
  expect((await adapter.createRun({sessionRef:'api:alice',inputRef:'sealed:1',idempotencyKey:'key-1',role:'lead'})).kind).toBe('unknown');
});
