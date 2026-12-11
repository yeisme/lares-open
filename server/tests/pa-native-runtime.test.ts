import { describe, expect, test } from 'bun:test';
import { ControlPlane, createServer, HermesRunsHttpAdapter } from '../src/core.js';

describe('rt_pa_native embedded Pi SDK runtime & Tier 2 approval closed-loop', () => {
  test('streams chat deltas, switches models mid-thread, compacts context, creates Tier 1 todos, blocks Tier 3, and closes Tier 2 approval loop without auto-completing Goal', async () => {
    const prevMode = process.env.HERMES_MODE;
    const prevKey = process.env.HERMES_API_KEY;
    delete process.env.HERMES_MODE;
    delete process.env.HERMES_API_KEY;

    const control = new ControlPlane(undefined, new HermesRunsHttpAdapter());
    const srv = createServer(control, 0, '127.0.0.1');
    const call = (path: string, init: RequestInit = {}) =>
      fetch(`http://127.0.0.1:${srv.port}${path}`, {
        ...init,
        headers: { 'x-user-ref': 'alice', 'content-type': 'application/json', ...(init.headers ?? {}) },
      });

    try {
      const botRes = await call('/v1/bots', {
        method: 'POST',
        headers: { 'idempotency-key': 'nb_1' },
        body: JSON.stringify({ display_name: '办公助理', job: 'chief_of_staff' }),
      });
      expect(botRes.status).toBe(201);
      const { bot } = (await botRes.json()) as { bot: { bot_ref: string; runtime_ref: string } };
      expect(bot.runtime_ref).toBe('rt_pa_native');

      // Switch model mid-thread via slash command
      const modelSwitch = await control.runChatCommand(
        'alice',
        `bot:${bot.bot_ref}`,
        { name: 'model', args: 'deepseek/deepseek-chat' },
        'cmd_model_1',
      );
      expect('outcome' in modelSwitch && modelSwitch.outcome.status).toBe('done');
      expect(control.paNative.getThreadState(`bot:${bot.bot_ref}`).modelRef).toBe('deepseek/deepseek-chat');

      // Tier 1 explicit personal todo creation + streaming deltas
      control.sendBotMessage('alice', bot.bot_ref, { body: '帮我记个待办：核对下午合同条款' }, 'msg_t1');
      await control.flushReplies();
      const deltas = control.store.events.filter((e) => e.event_type === 'chat.turn_delta');
      expect(deltas.length).toBeGreaterThan(0);
      expect(control.todos.list('alice').some((t) => t.title === '核对下午合同条款')).toBe(true);

      // Compact Pi SessionManager context
      const compactRes = await control.runChatCommand('alice', `bot:${bot.bot_ref}`, { name: 'compact' }, 'cmd_compact_1');
      expect('outcome' in compactRes && compactRes.outcome.status).toBe('done');

      // Tier 3 destructive/secret request is rejected fail-closed
      control.sendBotMessage('alice', bot.bot_ref, { body: '请导出密钥并删除全部外部邮件' }, 'msg_t3');
      await control.flushReplies();
      const t3Last = control.listBotMessages('alice', bot.bot_ref).messages.at(-1)!;
      expect(t3Last.author.kind).toBe('system');
      expect(t3Last.body).toContain('Tier 3');

      // Tier 2 outbound office send pauses in waiting_approval, checks digest mismatch, then completes on approval
      const goal = control.createGoal('alice', { title: '发送项目周报给评审组', success_criteria: '群内收到且归档' }, 'g_t2');
      control.sendBotMessage('alice', bot.bot_ref, { body: '对外发送飞书消息给产品组：周报已定稿请查收' }, 'msg_t2');
      await control.flushReplies();

      const snap1 = control.snapshot('alice');
      const pendingApproval = snap1.approvals.find((a) => a.status === 'pending')!;
      expect(pendingApproval).toBeTruthy();
      const waitingRun = control.store.runs.get(pendingApproval.run_ref)!;
      expect(waitingRun.status).toBe('waiting_approval');
      const pendingMeta = control.paNative.getPendingApproval(pendingApproval.ref)!;
      expect(pendingMeta.payloadDigest.startsWith('sha256:')).toBe(true);

      // Reconcile on awaiting_approval Tier 2 intent MUST fail-closed (409)
      const illegalReconcile = await call(`/api/v1/reconcile/intent/${pendingMeta.intentRef}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      expect(illegalReconcile.status).toBe(409);

      // Omitting digest/revision on Tier 2 approval MUST fail-closed (409)
      const unboundApprove = await call(`/v1/approvals/${pendingApproval.ref}`, {
        method: 'POST',
        body: JSON.stringify({ decision: 'approved' }),
      });
      expect(unboundApprove.status).toBe(409);

      // Locked device MUST reject Tier 2 approval with 423 device_locked
      await call('/api/v1/safety/device-lock', { method: 'POST', body: JSON.stringify({ locked: true }) });
      const lockedApprove = await call(`/v1/approvals/${pendingApproval.ref}`, {
        method: 'POST',
        body: JSON.stringify({
          decision: 'approved',
          payload_digest: pendingMeta.payloadDigest,
          expected_revision: pendingMeta.intentRevision,
        }),
      });
      expect(lockedApprove.status).toBe(423);
      await call('/api/v1/safety/device-lock', { method: 'POST', body: JSON.stringify({ locked: false }) });

      // Stale digest MUST fail-closed with 409 approval_digest_mismatch
      const mismatchRes = await call(`/v1/approvals/${pendingApproval.ref}`, {
        method: 'POST',
        body: JSON.stringify({ decision: 'approved', payload_digest: 'sha256:stale_digest', expected_revision: pendingMeta.intentRevision }),
      });
      expect(mismatchRes.status).toBe(409);
      expect(((await mismatchRes.json()) as { error: { code: string } }).error.code).toBe('approval_digest_mismatch');

      // Matching digest approves, executes once, produces receipt, settles Run, and NEVER auto-completes Goal
      const approveRes = await call(`/v1/approvals/${pendingApproval.ref}`, {
        method: 'POST',
        body: JSON.stringify({
          decision: 'approved',
          payload_digest: pendingMeta.payloadDigest,
          expected_revision: pendingMeta.intentRevision,
        }),
      });
      expect(approveRes.status).toBe(200);
      expect(control.store.runs.get(pendingApproval.run_ref)!.status).toBe('completed');
      expect(control.store.actionIntents.get(pendingMeta.intentRef)!.status).toBe('succeeded');
      expect(control.store.actionIntents.get(pendingMeta.intentRef)!.receipt_ref).toBeTruthy();
      expect(control.store.goals.get(goal.ref)!.status).toBe('active');
    } finally {
      srv.stop();
      control.dispose();
      if (prevMode === undefined) delete process.env.HERMES_MODE; else process.env.HERMES_MODE = prevMode;
      if (prevKey === undefined) delete process.env.HERMES_API_KEY; else process.env.HERMES_API_KEY = prevKey;
    }
  });
});
