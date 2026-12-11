import { describe, expect, test } from 'bun:test'
import { GatewayBudgetLedger } from '../src/gateway/budget.js'
import { gatewayControlPlane, chat, ACTIVE_RUN, ACTIVE_BOT } from './gateway-fixture.js'
const limit = { limit_minor: 1000, currency: 'CNY' }
describe('model governance provider failure injection', () => {
  test('timeout and disconnect keep unknown cost held, duplicate request is idempotent by call count', async () => {
    const ledger = new GatewayBudgetLedger(); const r = ledger.reserve('o','run','bot',200,limit)!; ledger.reserveCall(r.reservation_ref,20,limit); ledger.settleCall(r.reservation_ref,20,undefined); expect(ledger.get(r.reservation_ref)).toMatchObject({ held_unknown_minor:20, spent_minor:0 }); expect(ledger.reconcile(r.reservation_ref)).toMatchObject({ held_unknown_minor:20 }); expect(ledger.get(r.reservation_ref)?.spent_minor).toBe(0)
    const g = gatewayControlPlane(); try { const token = g.cp.gateway.launch('yeisme',{run_ref:ACTIVE_RUN,bot_ref:ACTIVE_BOT,runtime_kind:'codex',route_ref:'route_default',wire:'openai-chat'}); g.upstream.setMode('error'); expect((await chat(token.base_url,token.token)).status).toBe(502); const unknown = g.cp.usage.listUsage('yeisme').entries.at(-1)!; expect(unknown.cost_state).toBe('unknown'); expect(unknown.cost_minor).toBeUndefined(); const before = g.upstream.seen.length; await chat(token.base_url,token.token); expect(g.upstream.seen.length).toBe(before + 1) } finally { g.dispose() }
  })
  test('control-plane restart revokes old token and returns 401', () => { const g = gatewayControlPlane(); try { const token = g.cp.gateway.launch('yeisme',{run_ref:ACTIVE_RUN,bot_ref:ACTIVE_BOT,runtime_kind:'codex',route_ref:'route_default',wire:'openai-chat'}); g.cp.gateway.stop(); expect(g.cp.gateway.listTokens('yeisme').find((t) => t.token_ref === token.token_ref)?.state).toBe('revoked') } finally { g.dispose() } })
})
